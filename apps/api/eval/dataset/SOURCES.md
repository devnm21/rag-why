# Corpus sources

Retrieved 2026-12-12. Files under `docs/` are unmodified copies except `d5_memo.md`, which is synthetic.

| Key | File(s) | Source | License / status |
| --- | --- | --- | --- |
| `d1_fees` v1 | `docs/d1_fees.v1.pdf` | USPTO, "USPTO fee schedule – Patent fees only", effective through January 18, 2025 (last revised January 1, 2025). `https://www.uspto.gov/sites/default/files/documents/Patents-fees-effective-through_1-18-25.pdf` | US federal government work, public domain |
| `d1_fees` v2 | `docs/d1_fees.v2.pdf` | USPTO, "USPTO fee schedule", effective January 19, 2025 (last revised November 1, 2026). `https://www.uspto.gov/sites/default/files/documents/USPTO-fee-schedule_current.pdf` | US federal government work, public domain. The URL always serves the newest revision, so this copy is the frozen reference |
| `d2_spec` | `docs/d2_spec.md` | Kubernetes website repository, `content/en/docs/concepts/workloads/pods/pod-lifecycle.md`. `https://raw.githubusercontent.com/kubernetes/website/main/content/en/docs/concepts/workloads/pods/pod-lifecycle.md` | CC BY 4.0, © The Kubernetes Authors. Contains Hugo shortcodes, kept as is |
| `d3_data` | `docs/d3_data.csv` | FDIC BankFind API, failures with `FAILYR` 2008 to 2012, fields CERT, NAME, CITYST, FAILDATE, SAVR, RESTYPE, QBFASSET, QBFDEP, COST. `https://api.fdic.gov/banks/failures?filters=FAILYR:[2008 TO 2012]&fields=...&format=csv` | US federal government data, public domain |
| `d4_rfc` | `docs/d4_rfc.txt` | IETF, RFC 6585 "Additional HTTP Status Codes". `https://www.rfc-editor.org/rfc/rfc6585.txt` | IETF Trust legal provisions (redistribution of the unmodified document is permitted) |
| `d5_memo` | `docs/d5_memo.md` | Synthetic. Drafted by Cursor Composer 2.5 from instructions in the E1 task, reviewed by a human | Synthetic, no source |

Notes
- `d1_fees` v1 to v2 is a real fee change, which is what the `version_currency` questions use (for example basic utility filing fee $320 to $350).
- The v2 table pages are detected as table structure by the product extractor, so the pipeline reads them through the vision model. Quotes in the gold labels come from native PDF text, so retrieval matching for those pages uses page overlap plus the gold answer value (see the spec).
