# Ask Simplicon

This assistant supports a multi-turn conversation on the website, sign-in screen, organizer and workspace. It remembers the stated tax year, country, account status, current step and pending question during the open chat. It cannot access account data, create tickets or message staff. A callback opens a new tab with a generic draft. The visitor must enter contact details and submit it. The staff demo simulates submission locally.

The browser handles privacy checks, buttons, sensitive questions and guided follow-ups. In a loopback Vite preview, Qwen 3 4B through Ollama interprets typed messages, including casual conversation, requests to simplify, and questions in other languages. It selects relevant notes from the knowledge base, drafts plain text, and checks it against those notes. The app enforces the links and actions, screens for unsupported numbers and private inputs, and uses fixed answers for protected topics. The model and its review can make mistakes. English is the fallback language, including most workflow buttons. The built site uses the browser flow and classifier alone. It does not connect to visitors’ local models.

## Updating the assistant

1. Edit `assistant/topics.json`. Each key contains sample questions, a short public answer and an optional pair of link text and destination. Use synthetic examples only. Keep private client information, internal procedures, secrets and case-specific advice out of this file.
2. Check the wording and destination against the corresponding site or portal page. Have the tax team review answers before publication. Keep personal decisions, calculations and account lookups out of scope. Test new exclusions in `src/assistant/answer.ts`.
3. From the project root, use Node 24 and the existing project dependencies.

```sh
node --experimental-strip-types assistant/train.mjs
node --experimental-strip-types tests/assistant.mjs
node --experimental-strip-types tests/assistant-conversation.mjs
npm run build
```

The first command regenerates `src/assistant/model.json` deterministically. Keep this file together with changes to examples or feature extraction. The build uses this artifact directly. The training examples themselves are not included in the runtime bundle. Tests check the fixed examples and additional behavior cases. They do not measure accuracy on real client questions.

## Privacy and limits

The classifier uses logistic regression on word features. Matching can be wrong, especially for mixed topics. The privacy check is a best-effort filter for common identifiers. It cannot identify every sensitive string. Keep personal details out of chat. In local development, free-text questions that pass the checks can go to a local Ollama process through the loopback server with the last four screened exchanges, tax year, country and topic hints. No profile, file or ticket data is read for the model. The server does not log messages or keep a chat database. The widget keeps the transcript in memory and clears it on close or Start over. Do not add chat capture to analytics or session recording.

## Content references

- Site content comes from the services, pricing, resources, about, US filing, India filing and refund pages. Check workflow instructions against the organizer, questionnaire and ticket controls in the portal.
- [IRS document checklist](https://www.irs.gov/filing/gather-your-documents), [1099-B](https://www.irs.gov/forms-pubs/about-form-1099-b), [1099-G](https://www.irs.gov/forms-pubs/about-form-1099-g)
- [Form 1040](https://www.irs.gov/forms-pubs/about-form-1040), [Form 1040-NR](https://www.irs.gov/forms-pubs/about-form-1040-nr), [capital gains](https://www.irs.gov/taxtopics/tc409)
- [IRS ITIN overview](https://www.irs.gov/tin/itin/individual-taxpayer-identification-number-itin), [Social Security number](https://www.ssa.gov/number-card)
