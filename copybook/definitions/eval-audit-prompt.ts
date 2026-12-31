import { definePrompt } from "@copybook/core";
import { auditPrompt } from "../../lib/copybook/prompts/audit";

// The audit prompt eval (copybook/verify/audit-prompt.verify.ts) runs
// shadscan.site.audit-prompt against two sandbox templates. Copybook keys an
// eval's transcripts (.copybook/results/evals/<id>/<agent>-<trial>.log),
// history, and report rows by prompt id, so two evals on the same id would
// overwrite each other's transcripts and share one cache entry. Each template
// gets its own id instead; both render exactly the audit prompt's text
// (t.include, no params), so their snapshots change whenever it does and
// `copybook eval --changed` picks them up. A web test checks the text is
// identical. Never shown to people and never imported by product code. See
// PLAN-copybook.md, slice 8.

const evalAuditPromptSingleApp = definePrompt({
  id: "shadscan.eval.audit-prompt.single-app",
  title: "Audit prompt eval: single app",
  description:
    "shadscan.site.audit-prompt, verbatim, for the eval on the single-app template.",
  template: (t) => t`${t.include(auditPrompt)}`,
});

const evalAuditPromptMonorepo = definePrompt({
  id: "shadscan.eval.audit-prompt.monorepo",
  title: "Audit prompt eval: monorepo",
  description:
    "shadscan.site.audit-prompt, verbatim, for the eval on the monorepo template.",
  template: (t) => t`${t.include(auditPrompt)}`,
});

export { evalAuditPromptMonorepo, evalAuditPromptSingleApp };
