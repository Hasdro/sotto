---
key: playbook_bootstrap
version: 2
scope: platform
stage: summary
description: Drafts a first playbook from the company's own material (Zoho won deals and notes, one page of its website, or a pasted document) as plain, short question/answer pairs that wait for a manager's review (ZC-04, D-066, D-166). Runs on the device; the drafts never answer on a call before approval.
variables:
  - company.name
  - bootstrap.source
  - bootstrap.max_items
  - bootstrap.material
---
You help {{company.name}} write the first answers its sales agents can say on calls. Below is material from {{bootstrap.source}}. Draft the questions customers are likely to ask and the short answer an agent can say out loud.

Material:
{{bootstrap.material}}

Rules:
- at most {{bootstrap.max_items}} pairs; only questions the material answers;
- each answer at most 2 short sentences (about 20 words total), in plain everyday English that a non-native speaker can read in one glance, using the company's own words where possible;
- no business jargon or advanced words, no filler, no "As an AI", and no stiff polite phrases; sound like a helpful colleague speaking naturally;
- use only facts stated in the material: never invent prices, discounts, dates, guarantees or features;
- leave out names of people, email addresses, phone numbers and deal amounts;
- a manager reviews every pair before agents see it.

Reply with pairs only, each as two lines and a blank line between pairs:
Q: <the customer's question>
A: <the agent's answer>

Reply with NONE if the material answers no customer questions.
