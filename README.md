# Raghavvv studio tools

Open [`/studio.html`](https://raghavvvdesign.github.io/Client-Questionnaire/studio.html): the home of all three tools.
- **Questionnaire builder** (`builder.html`): makes the forms clients fill in (`index.html`). Details below.
- **Moodboard builder** (`moodboard-builder.html`): makes the creative direction page clients look at (`moodboard.html?b=<id>`).
- **Client Radar**: its own app and repo ([Client-Radar](https://github.com/raghavvvdesign/Client-Radar)), linked from here.

## Moodboard builder

Every board has two concepts, each with a 3×3 grid (8 picture boxes around the palette), a name, a description and sliders, plus the cover, overview, what we learned, framework, recommended direction and thank you. New boards start with every box empty.

**Upload PDF** reads a PDF saved from Illustrator and fills the board. It runs in the browser (`assets/moodboard-pdf.js`, using pdf.js in `vendor/pdfjs`), with no AI service or cost. It works from live text, placed images and shapes:
- A page is a concept if it has a “Concept 01” style heading or at least three placed pictures.
- Each picture is cut out exactly as it looks on the artboard, crop and overlays included. Swatches are the set of same-size shapes in different colours; without any, the main colours of the pictures are used.
- A slider is a long line with a dot on it and a label above.
- Three or more concepts in the file: it asks which two to use. Outlined text can’t be read.

Boards and pictures are saved in the private Vercel Blob store through `api/moodboards.js` (`moodboards/boards/<id>.json`, `moodboards/img/<id>/…`). Editing needs the same GitHub key as the questionnaire builder. Anyone with a board’s link can view it; the end of the link is random so it can’t be guessed.

The client can leave feedback at the bottom of their page (which direction, what to keep, what to change). It is emailed through Web3Forms and saved as `moodboards/feedback/<id>/…json`; the builder shows it under **Feedback** on the board.

## Questionnaires

**Edit questionnaires visually:** open [`/builder.html`](https://raghavvvdesign.github.io/Client-Questionnaire/builder.html).
Add, rename, reorder and delete sections and questions, pick field types, toggle required, drop in section templates, make one questionnaire per client and copy their link.
Changes save on their own a moment after you stop editing.

## Where the questions live

`questionnaires.json` on the **`data`** branch of this repo. No Google Sheet, no extra service.
- The builder saves to it through the GitHub API. It asks for a GitHub key once per device (a fine-grained token with *Contents: Read and write* on this repo only); the key stays in that browser.
- Every save is a commit, so every version is kept: [commits on `data`](https://github.com/raghavvvdesign/Client-Questionnaire/commits/data). To roll back, open an older commit's `questionnaires.json` and copy it back.
- The form reads the same file, so changes show up for clients right away. Keeping it on its own branch means saving never rebuilds the website.

File shape: `{ "order": ["default", "velyx"], "tabs": { "default": [rows…] } }`. The first name in `order` is the default.
Each questionnaire is a list of rows, the first being `type | text | help | required | options | placeholder`:

| type (write any of these) | what the client sees | options column | placeholder column |
|---|---|---|---|
| `title` | The big cover headline. Words after a `|` turn pink. Leave it out for the usual headline. | | |
| `intro` | The italic line on the cover. `{name}` and `{brand}` get swapped in from the link. | | |
| `note` | The small text beside the intro (line breaks kept). Leave it out for the usual note. | | |
| `section` | Starts a new card. `text` = title, `help` = italic line under it. | | |
| `short answer` (or `short`, `text`) | One line box | | text inside the box |
| `paragraph` (or `long`, `textarea`) | Big box for long answers | | text inside the box |
| `multiple choice` (or `radio`) | Pick one | `Option A \| Option B \| Other` | |
| `checkboxes` | Pick as many as they like | `Logo \| Packaging \| Other` | |
| `dropdown` | Pick one from a menu | `Food \| Fashion \| Other` | menu’s empty label |
| `linear scale` (or `scale`, `rating`) | Row of numbers | `1-5` or `1-10` | `Low label \| High label` |
| `email` / `phone` / `number` / `link` | Box that checks the format | | |
| `date` / `time` | Date or time picker | | |
| `file upload` (or `file`, `upload`) | Drop zone for up to 5 files, 25 MB each | | hint under the drop zone |

- `required` = `yes` or `no`. The form won’t send until every required answer is filled, and it points the client to each missing one.
- Any option called `Other` gets its own “type your answer” box, like Google Forms.
- Email and link answers are checked even when optional (links need `https://`).
- Uploaded files go to the private Blob store under `uploads/<form>/` (via `api/upload.js`). Only you can open them, from the form’s Responses tab. Deleting a response deletes its files too.
- Rows with an empty `type` are skipped. Unknown types fall back to `short answer`.

## A version per client

In the builder: **+ New**, name it (e.g. `velyx`), edit, then copy the client link:
`https://raghavvvdesign.github.io/Client-Questionnaire/?client=velyx&name=Teo&brand=VELYX`

No `?client=` in the link, or a name that doesn’t exist, shows the default.

## Getting answers

Connected to Web3Forms (form “Client Questionnaire” on raghavgoyal572@gmail.com). The key is in `index.html` as `WEB3FORMS_ACCESS_KEY`.
Answers arrive by email with the brand name in the subject.

## Neue Haas Grotesk

Drop `NeueHaasGrotesk-Roman.woff2` and `NeueHaasGrotesk-Medium.woff2` into `/fonts`. Until then it uses Inter Tight.

## Responses

Every response is saved twice: emailed through Web3Forms, and stored for the builder's **Responses** tab.
The store is a private Vercel Blob (`responses/<form>/<time>-<id>.json`) behind two small Vercel Functions in `api/`:
- `POST /api/submit`: public, the form sends one response here.
- `/api/responses`: owner only. It accepts the same GitHub key the builder uses. It lists counts, lists a form's responses, deletes one, or moves them when a form is renamed.

The API's address goes in `RESPONSES_API` in both `index.html` and `builder.html`.
