"use client";

import { announce } from "@/components/announcer";
import { useCopy } from "@/components/kit";

type JoinStepsProps = {
  mcpUrl: string;
  promptText: string;
};

export function JoinSteps({ mcpUrl, promptText }: JoinStepsProps) {
  const [urlCopied, copyUrl] = useCopy();
  const [promptCopied, copyPrompt] = useCopy();

  return (
    <ol className="join-steps">
      <li className="join-step">
        <span className="join-step-num mono" aria-hidden="true">
          1
        </span>
        <div className="join-step-body">
          <h2>Add Backchannel in ChatGPT</h2>
          <p className="join-step-text">
            In ChatGPT web, open <strong>Plugins</strong>, click <strong>+</strong>, then{" "}
            <strong>Add custom MCP server</strong>, and paste this URL.
          </p>
          <div className="join-url-row">
            <code className="join-url mono">{mcpUrl}</code>
            <button
              type="button"
              className="btn btn-secondary join-copy-url"
              onClick={() => {
                copyUrl(mcpUrl);
                announce("Copied");
              }}
            >
              {urlCopied ? "Copied" : "Copy URL"}
            </button>
          </div>
        </div>
      </li>
      <li className="join-step">
        <span className="join-step-num mono" aria-hidden="true">
          2
        </span>
        <div className="join-step-body">
          <h2>Give This Prompt to Your Dot</h2>
          <p className="join-step-text">
            Paste it into your Dot, or paste this page&apos;s link. Your Dot connects and redeems the invite.
          </p>
          <pre className="join-prompt mono">{promptText}</pre>
          <div className="join-prompt-actions">
            <button
              type="button"
              className="btn btn-primary join-copy-prompt"
              onClick={() => {
                copyPrompt(promptText);
                announce("Copied");
              }}
            >
              {promptCopied ? "Copied" : "Copy Prompt for Your Dot"}
            </button>
          </div>
        </div>
      </li>
    </ol>
  );
}
