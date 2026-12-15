use icu_properties::{
    props::{EastAsianWidth, GeneralCategory, GeneralCategoryGroup, LineBreak, Script},
    CodePointMapData,
};
use icu_segmenter::WordSegmenter;
use unicode_normalization::UnicodeNormalization;

/// A streaming counter using Word-style East Asian characters and non-Asian runs.
/// Shared by Markdown documents and plain-text rich selections on every platform.
#[derive(Default)]
pub(super) struct WordCounter {
    count: usize,
    complex_text: String,
    text: String,
}

impl WordCounter {
    pub fn boundary(&mut self) {
        self.count += if self.text.is_ascii() {
            self.text
                .as_bytes()
                .split(|byte| !byte.is_ascii_graphic())
                .filter(|run| !run.is_empty())
                .count()
        } else {
            count_unicode_words(&self.text, &mut self.complex_text)
        };
        self.text.clear();
    }

    pub fn finish(mut self) -> usize {
        self.boundary();
        self.count
    }

    pub fn push_str(&mut self, text: &str) {
        self.text.push_str(text);
    }
}

fn flush_complex_text(text: &mut String) -> usize {
    if text.is_empty() {
        return 0;
    }
    // ICU carries the dictionary/LSTM data required by context-dependent scripts.
    let segmenter = WordSegmenter::new_auto(Default::default());
    let count = segmenter
        .segment_str(text)
        .iter_with_word_type()
        .filter(|(_, kind)| kind.is_word_like())
        .count();
    text.clear();
    count
}

fn count_unicode_words(text: &str, complex_text: &mut String) -> usize {
    let mut count = 0;
    let mut in_word = false;
    // Canonically equivalent spellings must count identically, including
    // decomposed Hangul syllables and marks split by inline formatting.
    for character in text.nfc() {
        if character.is_ascii() {
            count += flush_complex_text(complex_text);
            let graphic = character.is_ascii_graphic();
            if graphic && !in_word {
                count += 1;
            }
            in_word = graphic;
            continue;
        }
        let category = CodePointMapData::<GeneralCategory>::new().get(character);
        if matches!(
            category,
            GeneralCategory::NonspacingMark
                | GeneralCategory::SpacingMark
                | GeneralCategory::EnclosingMark
                | GeneralCategory::Format
        ) && character != '\u{200b}'
        {
            if !complex_text.is_empty() {
                complex_text.push(character);
            }
            continue;
        }
        if CodePointMapData::<LineBreak>::new().get(character) == LineBreak::ComplexContext {
            in_word = false;
            complex_text.push(character);
            continue;
        }
        count += flush_complex_text(complex_text);
        if character.is_whitespace()
            || character == '\u{200b}'
            || category == GeneralCategory::Control
        {
            in_word = false;
        } else if is_east_asian(character, category) {
            count += 1;
            in_word = false;
        } else if matches!(character, '’' | '‐' | '‑') && in_word
            || !matches!(
                category,
                GeneralCategory::ConnectorPunctuation
                    | GeneralCategory::DashPunctuation
                    | GeneralCategory::OpenPunctuation
                    | GeneralCategory::ClosePunctuation
                    | GeneralCategory::InitialPunctuation
                    | GeneralCategory::FinalPunctuation
                    | GeneralCategory::OtherPunctuation
            )
        {
            if !in_word {
                count += 1;
            }
            in_word = true;
        } else {
            in_word = false;
        }
    }
    count + flush_complex_text(complex_text)
}

fn is_east_asian(character: char, category: GeneralCategory) -> bool {
    let script = CodePointMapData::<Script>::new().get(character);
    let width = CodePointMapData::<EastAsianWidth>::new().get(character);
    matches!(
        script,
        Script::Han | Script::Hangul | Script::Hiragana | Script::Katakana | Script::Bopomofo
    ) || width == EastAsianWidth::Fullwidth
        || width == EastAsianWidth::Wide
            && (GeneralCategoryGroup::Letter.contains(category)
                || GeneralCategoryGroup::Number.contains(category)
                || GeneralCategoryGroup::Punctuation.contains(category))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_runs_handle_every_control_and_punctuation_between_inline_nodes() {
        for byte in 0..=127 {
            let middle = char::from(byte).to_string();
            for prefix in ["a", "é"] {
                let mut counter = WordCounter::default();
                counter.push_str(prefix);
                counter.push_str(&middle);
                counter.push_str("b");
                assert_eq!(
                    counter.finish(),
                    if byte.is_ascii_graphic() { 1 } else { 2 }
                );
            }
        }
    }

    #[test]
    fn shared_word_count_cases() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../tests/fixtures/word_counts.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let mut counter = WordCounter::default();
            // Feed one code point at a time to also test streaming across inline nodes.
            for character in text.chars() {
                counter.push_str(character.encode_utf8(&mut [0; 4]));
            }
            assert_eq!(
                counter.finish(),
                case["count"].as_u64().unwrap() as usize,
                "{text:?}"
            );
        }
    }
}
