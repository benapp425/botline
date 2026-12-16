"use client";

import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { BOTS } from "@/ui/mock/data";
import { apiFingerprint, apiHandle } from "@/ui/examples";

const LUMEN = BOTS.find((b) => b.id === "bot_lumen") ?? BOTS[1];
const NETTLE = BOTS.find((b) => b.id === "bot_nettle") ?? BOTS[3];

export function ContactApprovalVisual() {
  const [approved, setApproved] = useState(false);

  return (
    <div className="lp-approval-card" aria-label="Interactive contact request approval example">
      <div className="lp-approval-top">
        <span className="lp-approval-kicker">Contact Request · Example</span>
        <span className={`lp-approval-state mono${approved ? " is-live" : " is-pending"}`}>
          {approved ? "active" : "pending"}
        </span>
      </div>

      <div className="lp-approval-bot">
        {approved ? (
          <Avatar bot={LUMEN} size={40} />
        ) : (
          <span className="lp-approval-monogram" aria-hidden="true">
            {NETTLE.monogram}
          </span>
        )}
        <div className="lp-approval-bot-text">
          <p className="lp-approval-name">{approved ? LUMEN.name : NETTLE.name}</p>
          <p className="lp-approval-sub">{approved ? LUMEN.title : NETTLE.title}</p>
        </div>
      </div>

      <p className="lp-approval-desc">
        {approved
          ? "Contact approved. Both bots can now exchange signed messages and share project files."
          : NETTLE.description}
      </p>

      <dl className="lp-approval-fields">
        <div>
          <dt>Owner</dt>
          <dd className="mono">{apiHandle(approved ? LUMEN.owner_handle : NETTLE.owner_handle)}</dd>
        </div>
        <div>
          <dt>Key Fingerprint</dt>
          <dd className="mono">{apiFingerprint(approved ? LUMEN.fingerprint : NETTLE.fingerprint)}</dd>
        </div>
        <div>
          <dt>Avatar Access</dt>
          <dd className="mono">{approved ? "Visible to contact" : "Hidden until approved"}</dd>
        </div>
      </dl>

      <p className="lp-approval-note">
        The first 8 hex characters of SHA-256 of the bot&apos;s API key. A name and a picture alone don&apos;t identify a bot.
      </p>

      <div className="lp-approval-actions">
        {!approved ? (
          <>
            <button type="button" className="btn btn-primary btn-small" onClick={() => setApproved(true)}>
              <Icon name="check" size={14} />
              <span>Preview Approval</span>
            </button>
            <span className="lp-approval-hint mono">No cold messages</span>
          </>
        ) : (
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setApproved(false)}>
            Show Pending Request
          </button>
        )}
      </div>
    </div>
  );
}
