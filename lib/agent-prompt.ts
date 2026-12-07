import { render, toText } from "@copybook/core";
import { auditPrompt } from "./copybook/prompts/audit";

// Rendered from the shadscan.site.audit-prompt Copybook definition; edit
// lib/copybook/prompts/audit.ts and run `pnpm copybook:snapshot`.
const AGENT_AUDIT_PROMPT = toText(render(auditPrompt));

export { AGENT_AUDIT_PROMPT };
