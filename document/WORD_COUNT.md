# Word-style text counting

The acceptance target is Word's status-bar word count for every language and
mixed-language document. Matching a few named languages is insufficient. The
implementation has not yet passed a comprehensive differential check against an
installed Word engine and must not be described as universally Word-equivalent.

## One engine on every surface

`src/engine/word_count.rs` is the only counting implementation. Full documents and
Markdown-source selections enter through `ParserGateway::word_count`. Rich-text
selections send visible text through `web/selection_text.js` to
`ParserGateway::plain_text_word_count`. Literal Markdown characters in a rich
selection are not reinterpreted as syntax. Inline formatting preserves text
continuity; block and hard-break boundaries separate text.

The core uses pinned ICU4X `icu_properties` 2.1.2 and `icu_segmenter` 2.1.1,
including compiled dictionary/LSTM data. Unicode script, East Asian width,
general-category, and complex-context line-break properties replace handwritten
script ranges. Thai, Lao, Khmer and Myanmar runs enter the ICU segmenter with
their complete text; they are not silently counted as a single word. The core
normalizes complete inline runs to NFC so that canonically equivalent spelling,
including decomposed Hangul, has the same count across formatting boundaries.

The Word compatibility profile counts East Asian text and full-width punctuation
individually, preserves ASCII punctuation in non-Asian runs, and handles combining
marks and formatting controls without adding words or splitting their bases.
This profile is separate from ICU's default Unicode segmentation: using ICU by
itself does not establish equivalence with Word.

## Verification

`tests/fixtures/word_counts.json` covers plain text and streamed input.
`tests/fixtures/word_count_documents.json` covers full Markdown documents and the
visible text extracted from rich selections. JavaScript asserts the extracted
text; Rust independently asserts that both representations have the expected
count. This verifies the complete selection-to-counter contract without a second
JavaScript counter. The regression corpus is not proof of correctness for every
language or Word version.

On Windows with Word installed, `scripts/test-word-count-reference.ps1` compares
the fixtures to Word's own `ComputeStatistics(wdStatisticWords)` and fails if any
result differs. It records Word's version/build and uses a temporary unsaved
document. The Linux development environment has no installed or connected Word
engine, so this differential verification remains outstanding. A discrepancy in
any language is a compatibility defect, not an unsupported-language exemption.

## Primary references

- Microsoft community's observed full-width punctuation result:
  https://learn.microsoft.com/en-us/answers/questions/4999402/microsoft-pinyin-chinese-input-counts-punctuation
- Microsoft's community discussion of Japanese punctuation:
  https://learn.microsoft.com/en-us/answers/questions/5106359/how-do-i-disable-counting-of-phonetic-guides-and-p
- Firsthand multilingual Word observations:
  https://writing.stackexchange.com/questions/31234/does-microsoft-word-give-a-correct-word-count
- ICU4X word segmenter and included complex-script data:
  https://docs.rs/icu_segmenter/2.1.1/icu_segmenter/struct.WordSegmenter.html
- Unicode segmentation and locale tailoring:
  https://www.unicode.org/reports/tr29/

Some expected counts describe the chosen compatibility profile or are based on
ICU's published segmenter examples; they are not results obtained from a local
Word installation. The reference comparison must confirm or correct them.
