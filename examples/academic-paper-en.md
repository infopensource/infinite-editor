# Measuring incremental layout for long research manuscripts

<authors>
<author name="Lin Chen" affiliations="cs, lab" email="lin@example.org" />
<author name="Sam Lee" affiliations="cs" />

<affiliation id="cs" name="Department of Computer Science, Example University" />
<affiliation id="lab" name="Centre for Digital Publishing, Example Institute" />
</authors>

<abstract>

Long research manuscripts mix prose, equations, tables, and references. We compare a full layout pass with an incremental approach that measures changed paragraphs and reuses stable page geometry. The comparison separates the time needed to update the editor from the time needed to export an archival PDF.

**Keywords:** academic typesetting, incremental rendering, pagination

</abstract>

## 1. Introduction

English typography works best when readers can follow a line without jumping across wide gaps. A clear heading hierarchy separates the research question, methods, and results. By composing short paragraphs and using inline notation such as $n$ for document size and $k$ for changed blocks, we can inspect text and mathematics in the same reading flow.

## 2. Methods

We measured the time from the first edit to stable pagination. Trials used a fixed manuscript, the same paper size, and identical font settings. Each trial adjusted a single paragraph and waited for the editor to recompute the affected pages[^e1].

$$
T(n,k) = T_{\mathrm{index}}(n) + T_{\mathrm{layout}}(k).
$$

### 2.1 Measures

| Measure | Unit | Interpretation |
| --- | --- | --- |
| Layout latency | ms | Time until pagination settles |
| Peak allocation | MiB | Highest memory usage during a trial |
| PDF text fidelity | % | Share of source text recoverable from the PDF |

## 3. Discussion

A faster preview is useful only when it preserves the reading order and footnotes. Pairing timing data with a review of the exported pages helps distinguish changes in the editor from changes in the document itself.

## References

1. Knuth, D. E. *The TeXbook*. Addison-Wesley, 1984.

[^e1]: This manuscript demonstrates the layout and uses illustrative measures.
