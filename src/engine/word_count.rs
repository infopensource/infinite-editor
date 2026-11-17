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
    in_word: bool,
    complex_text: String,
    text: String,
}

impl WordCounter {
    pub fn boundary(&mut self) {
        self.process_text();
        self.flush_complex_text();
        self.in_word = false;
    }

    pub fn finish(mut self) -> usize {
        self.boundary();
        self.count
    }

    fn flush_complex_text(&mut self) {
        if self.complex_text.is_empty() {
            return;
        }
        // ICU carries the dictionary/LSTM data required by context-dependent scripts.
        // Keep a complete run, including across inline formatting changes.
        let segmenter = WordSegmenter::new_auto(Default::default());
        self.count += segmenter
            .segment_str(&self.complex_text)
            .iter_with_word_type()
            .filter(|(_, kind)| kind.is_word_like())
            .count();
        self.complex_text.clear();
    }

    pub fn push_str(&mut self, text: &str) {
        self.text.push_str(text);
    }

    fn process_text(&mut self) {
        let text = std::mem::take(&mut self.text);
        // Canonically equivalent spellings must count identically, including
        // decomposed Hangul syllables and marks split by inline formatting.
        for character in text.nfc() {
            let category = CodePointMapData::<GeneralCategory>::new().get(character);
            if matches!(
                category,
                GeneralCategory::NonspacingMark
                    | GeneralCategory::SpacingMark
                    | GeneralCategory::EnclosingMark
                    | GeneralCategory::Format
            ) && character != '\u{200b}'
            {
                if !self.complex_text.is_empty() {
                    self.complex_text.push(character);
                }
                continue;
            }
            if CodePointMapData::<LineBreak>::new().get(character) == LineBreak::ComplexContext {
                self.in_word = false;
                self.complex_text.push(character);
                continue;
            }
            self.flush_complex_text();
            if character.is_whitespace()
                || character == '\u{200b}'
                || category == GeneralCategory::Control
            {
                self.in_word = false;
            } else if is_east_asian(character, category) {
                self.count += 1;
                self.in_word = false;
            } else if character.is_ascii_punctuation()
                || matches!(character, '’' | '‐' | '‑') && self.in_word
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
                // Word keeps ASCII punctuation in runs: hello,world, 3.14, URLs,
                // apostrophes and hyphens. Standalone ASCII punctuation also counts.
                if !self.in_word {
                    self.count += 1;
                }
                self.in_word = true;
            } else {
                self.in_word = false;
            }
        }
    }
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
