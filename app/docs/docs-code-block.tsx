import { CollapsibleCode } from "@/components/collapsible-code";
import { CopyButton } from "@/components/copy-button";

interface DocsCodeBlockProps {
  code: string;
  collapsible?: boolean;
  label: string;
  language: "bash" | "markdown" | "text";
}

function DocsCodeBlock({
  code,
  collapsible = false,
  label,
  language,
}: DocsCodeBlockProps) {
  return (
    <div className="not-typeset relative mt-4 overflow-hidden border bg-code">
      <div className="flex h-10 items-center justify-between border-b px-4">
        <span className="font-mono text-muted-foreground text-xs">{label}</span>
        <CopyButton
          aria-label={`Copy ${label}`}
          className="size-7 rounded-none"
          size="icon-sm"
          text={code}
          variant="ghost"
        />
      </div>
      {collapsible ? (
        <CollapsibleCode
          className="whitespace-pre-wrap break-words font-mono text-code-foreground"
          code={code}
          language={language}
          preClassName="p-4 text-sm leading-6"
        />
      ) : (
        <pre className="whitespace-pre-wrap break-words p-4 text-sm leading-6">
          <code
            className="font-mono text-code-foreground"
            data-language={language}
            data-slot="code-block"
          >
            {code}
          </code>
        </pre>
      )}
    </div>
  );
}

export type { DocsCodeBlockProps };
export { DocsCodeBlock };
