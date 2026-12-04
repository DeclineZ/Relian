# ReLian

ReLian is a NotebookLM-style study app. Upload PDFs and it builds a searchable notebook. You can ask questions and get answers that cite the page they came from, generate flashcards and quiz questions across Bloom's taxonomy, have free-text answers graded against a rubric, and schedule reviews with SM-2 spaced repetition. It works in English and Thai.

Everything runs locally by default: an embedded Postgres with pgvector, local embedding and reranking models, and any LLM you point it at. That includes your own Antigravity CLI sign-in, so no API key is needed.

## What it does

- **Cited answers.** Ask your sources anything. Every claim in the answer carries a marker like `[S2]` that opens the exact passage and links to that page of the PDF. When the sources don't cover a question, ReLian says so instead of guessing.
- **Flashcards and quizzes from your PDFs.** Decks cover the whole document, not just the first pages. Each card and question is tagged with a Bloom level (Remembering → Creating) and the pages it came from.
- **Rubric grading.** Each quiz question has key points. The LLM marks each one covered, partial or missing and quotes your words as evidence; the score itself is computed from that, so grades are consistent and explainable.
- **SM-2 spaced repetition.** Again / Hard / Good / Easy on cards, and quiz grades feed the same scheduler.
- **Explanations and follow-up cards** grounded in the same notebook.
- **Mind maps, XP and community decks** carried over from the original app.

### Screenshots

Flashcard generation
<img width="1920" height="1080" alt="Flashcard generation" src="https://github.com/user-attachments/assets/6a40e207-3209-4682-9281-6ab10c50b5ff" />

Summaries with Mermaid mind maps
<img width="1920" height="1080" alt="Summaries" src="https://github.com/user-attachments/assets/28d04b73-4bc6-4e59-ab62-bcc56e5ba51f" />

Cards with illustrations
<img width="1920" height="1080" alt="Cards with illustrations" src="https://github.com/user-attachments/assets/967ee6b7-a99e-4fca-a6e3-0807c3ac43b0" />

SM-2 review
<img width="1920" height="1080" alt="SM-2 review" src="https://github.com/user-attachments/assets/ca718e07-40bf-475d-8818-9a474fcfdaae" />

Open-ended quizzes with AI grading
<img width="1920" height="1080" alt="Quizzes" src="https://github.com/user-attachments/assets/77243085-58f6-47ad-8d2e-3a8961138aae" />

AI explanations
<img width="1920" height="1080" alt="AI explanations" src="https://github.com/user-attachments/assets/0ca81d72-6e7c-4f48-861c-d54cd0c1a9bc" />

Gamification and community
<img width="1920" height="1080" alt="Gamification and community" src="https://github.com/user-attachments/assets/655aa11b-5b13-4ec4-8cab-d2fc861978f9" />

## How retrieval works

```mermaid
flowchart LR
  subgraph Ingest
    PDF --> X[Extract pages<br/>unpdf] --> R[Thai repair<br/>+ cleanup] --> S[Semantic chunking<br/>page-aware] --> E[Embed<br/>multilingual-e5]
    S --> T[ICU tokenize<br/>BM25 postings]
  end
  E --> PG[(Postgres + pgvector<br/>HNSW)]
  T --> PG
  subgraph Query
    Q[Question] --> RW[Rewrite follow-ups] --> V[Vector search] & B[BM25 in SQL]
    V & B --> F[Reciprocal Rank Fusion] --> CE[Cross-encoder rerank<br/>bge-reranker-v2-m3] --> M[MMR] --> LLM[LLM with numbered sources] --> C[Validated citations]
  end
  PG --> V & B
```

**Semantic chunking.** Pages are split into sentences, and each sentence is embedded. Cosine distance between neighbouring sentence windows measures topic drift. Breakpoints are placed where that drift exceeds the document's own 90th percentile, with headings acting as hard boundaries, and chunks are kept between 60 and 240 tokens. Each chunk keeps its page range and section heading. Those are what make page citations possible, and they are prepended to the text before embedding.

**Hybrid search.** Dense search catches paraphrases, and BM25 catches exact terms, names and numbers. BM25 is real Okapi BM25 (k1 = 1.2, b = 0.75) computed in SQL over an inverted index table, so it runs on any Postgres, Supabase included, with no extensions beyond pgvector. Postgres full-text search can't segment Thai, which has no spaces between words, so terms come from ICU word segmentation (`Intl.Segmenter`) in Node. The two ranked lists are merged with Reciprocal Rank Fusion (k = 60), the top 12 go through a multilingual cross-encoder, and MMR removes near-duplicate passages before the top 6 reach the LLM.

**Query routing.** Whole-document questions ("summarize this", "what are the key terms?", "สรุปเนื้อหา") aren't about any single passage. Those get a coverage sample instead: k-means over chunk embeddings, then a pick from each cluster in reading order. Specific questions get the search pipeline above, and clearly off-topic ones are declined without an LLM call.

**Citations.** Sources are given to the model as numbered `<source id="S3" from="notes.pdf, p. 4">` blocks. After generation, markers are normalised (`[S1, S3]`, `【S2】` and `(S1; S2)` all become `[S1][S3]`). Numbers that don't match a provided source are dropped, and the rest resolve to document, chunk and page.

**Thai PDF repair.** Many Thai PDFs draw tone marks that sit above a vowel (as in ที่ and น้ำ) with glyphs that have no Unicode mapping, so they extract as `U+0000` and break both search and embeddings. ReLian restores each missing mark by scoring the possible spellings with a unigram language model: Viterbi segmentation over the SentencePiece vocabulary that ships with the embedding model.

### Retrieval evaluation

`npm run eval` indexes the test PDFs with the real models in a throwaway database. It then runs 31 hand-labelled questions (20 English, 11 Thai; about half paraphrased so they share no keywords with the answer) through each retriever:

| Retriever | Hit@1 | Hit@3 | MRR@5 | Hit@1 (en) | Hit@1 (th) | p50 latency (CPU) |
|---|---:|---:|---:|---:|---:|---:|
| Vector (pgvector HNSW) | 80.6% | 93.5% | 0.876 | 80.0% | 81.8% | 17 ms |
| BM25 (SQL) | 83.9% | 93.5% | 0.884 | 85.0% | 81.8% | 10 ms |
| Hybrid (RRF) | 77.4% | 96.8% | 0.868 | 75.0% | 81.8% | 24 ms |
| **Hybrid + cross-encoder rerank** | **93.5%** | **100%** | **0.968** | **95.0%** | **90.9%** | 2.5 s |

It's a small corpus (11 chunks), so read these as a regression check rather than a benchmark. Fusion widens recall (Hit@3) and the cross-encoder gets the right passage to the top. Run `npm run eval -- --pdf your.pdf --synthetic 40` to evaluate on your own material with LLM-written questions.

The eval also changed the design. The first reranker, mmarco-mMiniLMv2, made hybrid results worse on mixed Thai/English notebooks, so the default is now bge-reranker-v2-m3. It also showed that absolute relevance thresholds can't tell "summarize this" apart from an off-topic question, which is why broad questions are routed separately.

## LLM providers

Any OpenAI-compatible API works through one `fetch`-based adapter, with streaming, retries, and JSON-schema structured output plus a validation-and-repair pass.

| `LLM_PROVIDER` | Needs | Notes |
|---|---|---|
| `antigravity` | the `agy` CLI, signed in | Uses the models your Antigravity account has (default `gemini-4-neon-medium`). Each call runs headless in an empty sandboxed workspace with tools disabled, `--json-schema` for structured output, and the conversation is deleted afterwards. Slower (about 20–90 s per call). |
| `groq` | `GROQ_API_KEY` | Fast. Default `openai/gpt-oss-120b`, fast tier `llama-3.1-8b-instant`. |
| `openai`, `gemini`, `openrouter` | the matching API key | |
| `ollama`, `lmstudio` | a local server | Fully offline. `<think>` blocks from reasoning models are stripped. |
| `openai-compatible` | `LLM_BASE_URL` | vLLM, llama.cpp server, LiteLLM, etc. |

With no `LLM_PROVIDER` set, ReLian picks the first API key it finds, then falls back to `agy` if it's installed.

## Running it

Requires Node 22+. Models (~700 MB) download on first use into `backend/.cache/models`.

```powershell
cd backend
npm install
copy .env.example .env      # optional: add an API key or set LLM_PROVIDER
npm run warmup              # optional: download the embedding and reranker models now
npm run dev                 # http://localhost:5001
```

```powershell
cd frontend
npm install
npm run dev                 # http://localhost:5173, proxies /api to :5001
```

The default database is PGlite (Postgres compiled to WebAssembly) in `backend/data/pglite`, so nothing else needs installing. To use a real Postgres instead:

```powershell
docker compose up -d
$env:DATABASE_URL = "postgres://relian:relian@localhost:5433/relian"; npm run dev
```

For Supabase, set `DATABASE_URL` to the project's connection string; the `vector` extension is enabled automatically.

### Scripts (in `backend/`)

| Command | What it does |
|---|---|
| `npm test` | Unit and integration tests (chunking, Thai repair, BM25 against a reference implementation, fusion, citations, both LLM adapters against a mock server, grading) |
| `npm run eval` | Retrieval evaluation, written to `eval/results/` |
| `npm run ingest -- -n <notebook> a.pdf b.pdf` | Index PDFs from the command line |
| `npm run reindex` | Re-embed everything after changing `EMBEDDING_MODEL` |
| `npm run warmup` | Download and load the local models |

`frontend/`: `npm test` runs the SM-2 tests.

### Deploying

The local defaults (embedded database, ~700 MB of models on CPU) suit a laptop or a small VM, not serverless functions; the backend bundle is too large for a Vercel function.

The live demo splits the two: Vercel builds only the frontend (`vercel.json` at the repo root), with `VITE_API_URL` pointing at a backend running on a home machine behind a Cloudflare Tunnel. That backend runs with `RATE_LIMIT=true` and `CORS_ORIGINS` set to the frontend's domain.

To run the backend serverless instead, on Vercel or similar, set `DATABASE_URL` (Supabase), `EMBEDDING_PROVIDER=openai` with an embeddings API, and `RERANKER=llm` or `RERANKER=none`. Rate limiting and a 4 MB upload cap switch on automatically when `NODE_ENV=production` or `VERCEL` is set.

## Project layout

```
backend/
  server.js                 Express app
  routes/                   HTTP routes (notebooks, chat, search, generation, grading)
  src/ingest/               PDF extraction, Thai repair, text utils, semantic chunker
  src/retrieval/            embeddings, BM25/vector SQL, RRF + MMR, reranker, citations, routing
  src/generation/           deck generation, chat, grading, explanations, prompts
  src/llm/                  OpenAI-compatible and Antigravity CLI adapters, structured output
  src/db/                   schema and PGlite / node-postgres connection
  scripts/                  eval, ingest, reindex, warmup
  eval/datasets/            labelled retrieval questions
  test/                     node:test suites and fixture PDFs
frontend/
  src/                      React + Vite + Tailwind app (Capacitor for mobile)
  src/components/sources/   citation markers, source viewer, safe markdown rendering
  src/lib/                  API client, SM-2, Bloom levels
```

## API

All routes are under `/api`. Long operations stream newline-delimited JSON events.

| Route | |
|---|---|
| `POST /generate-deck?stream=1` | multipart `pdf`, `notebookId`: index the PDF and generate a deck |
| `GET /notebooks/:id` / `DELETE /notebooks/:id` | list sources / delete a notebook |
| `POST /notebooks/:id/documents` | add a PDF (streams progress) |
| `POST /notebooks/:id/generate` | more cards and questions from selected documents |
| `POST /notebooks/:id/chat` | cited answer (streams `sources`, `delta`, `done`) |
| `POST /notebooks/:id/search` | inspect retrieval (`mode`: `hybrid`, `vector` or `bm25`) |
| `GET /chunks/:id`, `GET /documents/:id/file` | the passage behind a citation, the original PDF |
| `POST /grade`, `POST /explanation`, `POST /related-cards` | grading and study helpers |
| `GET /health` | providers in use |
