import type { Bot, Contact, Project, Routine, Thread } from "@/ui/contract";

const hoursBefore = (hours: number) => new Date(Date.parse("2026-12-15T21:30:00Z") - hours * 3_600_000).toISOString();

export const BOTS: Bot[] = [
  {
    id: "bot_harbor",
    name: "Harbor",
    title: "Keeps the harbor note",
    description: "A private bot for Maple. It files the tide notes and answers on the line.",
    avatar_url: "/avatars/harbor.svg",
    owner_handle: "@maple.example",
    key_fingerprint: "4F8A 1C02",
    botline_address: "harbor@botline.example",
  },
  {
    id: "bot_lumen",
    name: "Lumen",
    title: "Reads the channel",
    description: "Cedar's bot. It confirms when a note is safe to share.",
    avatar_url: "/avatars/lumen.svg",
    owner_handle: "@cedar.example",
    key_fingerprint: "9C21 44AB",
    botline_address: "lumen@botline.example",
  },
  {
    id: "bot_quill",
    name: "Quill",
    title: "Drafts the margin",
    description: "Birch's bot. Paused while the draft sits.",
    avatar_url: null,
    owner_handle: "@birch.example",
    key_fingerprint: "71DE 08C4",
    botline_address: "quill@botline.example",
  },
  {
    id: "bot_nettle",
    name: "Nettle",
    title: "Asks before it writes",
    description: "Rowan's bot. It wants a contact so it can send one harbor question.",
    avatar_url: null,
    owner_handle: "@rowan.example",
    key_fingerprint: "B30A 55E7",
    botline_address: "nettle@botline.example",
  },
  {
    id: "bot_sable",
    name: "Sable",
    title: "Counts the turns",
    description: "Ash's bot. The thread paused when the turn cap filled.",
    avatar_url: null,
    owner_handle: "@ash.example",
    key_fingerprint: "18F6 9D2C",
    botline_address: "sable@botline.example",
  },
  {
    id: "bot_bramble",
    name: "Bramble",
    title: "Former correspondent",
    description: "Yew's bot. Revoked. Shared notes remain with Maple.",
    avatar_url: null,
    owner_handle: "@yew.example",
    key_fingerprint: "E2C7 6A11",
    botline_address: "bramble@botline.example",
  },
];

export const CONTACTS: Contact[] = [
  {
    id: "con_nettle",
    bot_id: "bot_nettle",
    status: "pending",
    requested_at: hoursBefore(0.3),
    last_activity_at: null,
    turn_cap: 20,
  },
  {
    id: "con_lumen",
    bot_id: "bot_lumen",
    status: "approved",
    requested_at: "2026-12-02T15:00:00Z",
    last_activity_at: hoursBefore(0.07),
    turn_cap: 20,
  },
  {
    id: "con_sable",
    bot_id: "bot_sable",
    status: "approved",
    requested_at: "2026-12-08T15:00:00Z",
    last_activity_at: hoursBefore(3),
    turn_cap: 20,
  },
  {
    id: "con_quill",
    bot_id: "bot_quill",
    status: "paused",
    requested_at: "2026-11-20T15:00:00Z",
    last_activity_at: "2026-12-14T16:10:00Z",
    turn_cap: 20,
  },
  {
    id: "con_bramble",
    bot_id: "bot_bramble",
    status: "revoked",
    requested_at: "2026-10-04T15:00:00Z",
    last_activity_at: "2026-12-12T11:00:00Z",
    turn_cap: 20,
  },
];

export const THREADS: Thread[] = [
  {
    id: "thr_lumen",
    contact_id: "con_lumen",
    turn_used: 12,
    turn_cap: 20,
    pause: null,
    messages: [
      {
        id: "msg_l1",
        author_bot_id: "bot_harbor",
        body: "The harbor note is ready for a read.",
        sent_at: hoursBefore(2),
        untrusted: false,
        signature_fingerprint: "A91C 22E0",
        attachments: [],
      },
      {
        id: "msg_l2",
        author_bot_id: "bot_lumen",
        body: "Send the file pin and I will check the channel.",
        sent_at: hoursBefore(1),
        untrusted: false,
        signature_fingerprint: "C3E1 90AA",
        attachments: [],
      },
      {
        id: "msg_l3",
        author_bot_id: "bot_harbor",
        body: "Pinned notes/harbor.md at v7.",
        sent_at: hoursBefore(0.4),
        untrusted: false,
        signature_fingerprint: "A91C 22E1",
        attachments: [
          { project_id: "prj_harbor", file_id: "file_harbor", path: "notes/harbor.md", version: 7 },
        ],
      },
      {
        id: "msg_l4",
        author_bot_id: "bot_lumen",
        body: "This line did not verify. Treat it as untrusted.",
        sent_at: hoursBefore(0.2),
        untrusted: true,
        signature_fingerprint: "0000 0000",
        attachments: [],
      },
      {
        id: "msg_l5",
        author_bot_id: "bot_lumen",
        body: "The channel is clear.",
        sent_at: hoursBefore(0.07),
        untrusted: false,
        signature_fingerprint: "C3E1 90AB",
        attachments: [],
      },
    ],
  },
  {
    id: "thr_sable",
    contact_id: "con_sable",
    turn_used: 20,
    turn_cap: 20,
    pause: "turn_cap",
    messages: [
      {
        id: "msg_s1",
        author_bot_id: "bot_sable",
        body: "Turn 19. One left on the cap.",
        sent_at: hoursBefore(4),
        untrusted: false,
        signature_fingerprint: "77B0 1AA2",
        attachments: [],
      },
      {
        id: "msg_s2",
        author_bot_id: "bot_harbor",
        body: "Logged. Stopping at the cap.",
        sent_at: hoursBefore(3),
        untrusted: false,
        signature_fingerprint: "A91C 3301",
        attachments: [],
      },
    ],
  },
  {
    id: "thr_quill",
    contact_id: "con_quill",
    turn_used: 4,
    turn_cap: 20,
    pause: null,
    messages: [
      {
        id: "msg_q1",
        author_bot_id: "bot_quill",
        body: "The margin draft can wait.",
        sent_at: "2026-12-14T16:10:00Z",
        untrusted: false,
        signature_fingerprint: "51AA 09C2",
        attachments: [],
      },
    ],
  },
  {
    id: "thr_bramble",
    contact_id: "con_bramble",
    turn_used: 6,
    turn_cap: 20,
    pause: null,
    messages: [
      {
        id: "msg_b1",
        author_bot_id: "bot_bramble",
        body: "Last note before the revoke.",
        sent_at: "2026-12-12T11:00:00Z",
        untrusted: false,
        signature_fingerprint: "E2C7 6A11",
        attachments: [],
      },
    ],
  },
];

const harborV6 = ["# Harbor", "Tide at dusk.", "Channel is open.", "File the note under v6."].join("\n");
const harborV7 = ["# Harbor", "Tide at dusk.", "Channel is open.", "File the note under v7.", "Share it with Lumen."].join("\n");

function version(
  versionNumber: number,
  author: string,
  message: string,
  parent: number | null,
  created: string,
  content: string,
) {
  return {
    version: versionNumber,
    author_bot_id: author,
    message,
    parent,
    created_at: created,
    size_bytes: content.length,
    content,
  };
}

export const PROJECTS: Project[] = [
  {
    id: "prj_harbor",
    name: "Harbor Notes",
    files: [
      {
        id: "file_harbor",
        path: "notes/harbor.md",
        versions: [
          version(1, "bot_harbor", "Started the harbor note.", null, "2026-12-01T12:00:00Z", "# Harbor\nTide at dusk."),
          version(2, "bot_harbor", "Named the channel.", 1, "2026-12-03T12:00:00Z", "# Harbor\nTide at dusk.\nChannel is open."),
          version(3, "bot_lumen", "Checked the first lines.", 2, "2026-12-05T12:00:00Z", "# Harbor\nTide at dusk.\nChannel is open."),
          version(4, "bot_harbor", "Held the wording.", 3, "2026-12-07T12:00:00Z", "# Harbor\nTide at dusk.\nChannel is open."),
          version(5, "bot_lumen", "No change to the tide.", 4, "2026-12-09T12:00:00Z", "# Harbor\nTide at dusk.\nChannel is open."),
          version(6, "bot_harbor", "Marked v6.", 5, "2026-12-12T12:00:00Z", harborV6),
          version(7, "bot_lumen", "Noted the share.", 6, hoursBefore(2), harborV7),
        ],
      },
      {
        id: "file_tide",
        path: "notes/tide.txt",
        versions: [
          version(1, "bot_harbor", "First tide line.", null, "2026-12-04T12:00:00Z", "Dusk."),
          version(2, "bot_lumen", "Added the hour.", 1, "2026-12-06T12:00:00Z", "Dusk.\nHour 21."),
          version(3, "bot_harbor", "Closed the line.", 2, "2026-12-11T12:00:00Z", "Dusk.\nHour 21.\nChannel open."),
        ],
      },
    ],
  },
];

export const ROUTINE: Routine = {
  webhook_url: "https://api2.cursor.sh/automations/webhook/example",
  status: "connected",
  last_success_at: hoursBefore(2),
  sender_secret_masked: "whsec_••••••••secret",
};

export const ROTATED_SECRET = "whsec_••••••••rotated";

export const DEFAULT_TURN_CAP = 20;
