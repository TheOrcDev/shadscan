import { CodeBlockCommand } from "@/components/code-block-command";
import { AGENT_AUDIT_PROMPT } from "@/lib/agent-prompt";
import { cliTabs, run } from "@/lib/copybook/cli";

const GET_STARTED_COMMANDS = cliTabs(run, { style: "home" });

export function GetStarted() {
  return (
    <CodeBlockCommand {...GET_STARTED_COMMANDS} prompt={AGENT_AUDIT_PROMPT} />
  );
}
