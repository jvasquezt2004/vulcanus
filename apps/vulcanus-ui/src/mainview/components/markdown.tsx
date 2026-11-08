import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockLine } from "@/components/ui/code-block";

function HighlightedCode({ code, language }: { code: string; language: string }) {
	const lines = useHighlightedCode(code, language);
	return (
		<CodeBlock>
			<CodeBlockActions>
				<CodeBlockCopyButton value={code} />
			</CodeBlockActions>
			<CodeBlockContent className="text-[13px]">
				{lines.map((line, index) => (
					<CodeBlockLine key={index}>{line}</CodeBlockLine>
				))}
			</CodeBlockContent>
		</CodeBlock>
	);
}

const components: Components = {
	p: ({ className, ...props }) => <p className={cn("leading-relaxed", className)} {...props} />,
	a: ({ className, ...props }) => (
		<a className={cn("text-primary underline underline-offset-4", className)} target="_blank" rel="noreferrer" {...props} />
	),
	ul: ({ className, ...props }) => <ul className={cn("list-disc space-y-1 pl-5", className)} {...props} />,
	ol: ({ className, ...props }) => <ol className={cn("list-decimal space-y-1 pl-5", className)} {...props} />,
	h1: ({ className, ...props }) => <h1 className={cn("text-lg font-semibold", className)} {...props} />,
	h2: ({ className, ...props }) => <h2 className={cn("text-base font-semibold", className)} {...props} />,
	h3: ({ className, ...props }) => <h3 className={cn("text-sm font-semibold", className)} {...props} />,
	blockquote: ({ className, ...props }) => (
		<blockquote className={cn("border-l-2 pl-3 text-muted-foreground", className)} {...props} />
	),
	hr: () => <hr className="border-border" />,
	table: ({ className, ...props }) => (
		<div className="overflow-x-auto">
			<table className={cn("w-full border-collapse text-sm", className)} {...props} />
		</div>
	),
	th: ({ className, ...props }) => <th className={cn("border-b px-2 py-1 text-left font-medium", className)} {...props} />,
	td: ({ className, ...props }) => <td className={cn("border-b px-2 py-1", className)} {...props} />,
	// Fenced blocks arrive as <pre><code class="language-x">; unwrap so CodeBlock owns the <pre>.
	pre: ({ children }) => <>{children}</>,
	code: ({ className, children, ...props }) => {
		const language = /language-(\w+)/.exec(className ?? "")?.[1];
		const text = String(children ?? "");
		if (!language && !text.includes("\n")) {
			return (
				<code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]" {...props}>
					{children}
				</code>
			);
		}
		return <HighlightedCode code={text} language={language ?? "text"} />;
	},
};

export function Markdown({ children, className }: { children: string; className?: string }) {
	return (
		<div className={cn("flex min-w-0 flex-col gap-3 text-sm wrap-break-word", className)}>
			<ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
				{children}
			</ReactMarkdown>
		</div>
	);
}
