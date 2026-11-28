import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseListing } from "../parse";
import {
  GMAIL_QUERY,
  gmailSource,
  keepCards,
  keepConversations,
  MAX_CONVERSATIONS,
  SOURCES,
  type Source,
  Sources,
} from "../sources";
import { textOf } from "../types";
import { item } from "./fake";

const NOW = Date.parse("2026-11-02T12:00:00Z");
const HOUR = 3_600_000;

describe("reading tool answers", () => {
  test("a Markdown chat list: name, id, time and the last message", () => {
    const raw = [
      "- **Ada Lovelace** `4670000000@s.whatsapp.net` · 2026-11-02 10:40 UTC · 1 unread",
      "  Can we move the call to Friday?",
      "- **Book club** (group) `1203@g.us` · 2026-10-20 08:00 UTC",
      "  [image]",
    ].join("\n");
    const entries = parseListing(raw);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      key: "4670000000@s.whatsapp.net",
      name: "Ada Lovelace",
      head: "Can we move the call to Friday?",
    });
    expect(entries[0]?.last).toBe(Date.parse("2026-11-02T10:40:00Z"));
  });

  test("a pipe table without a header, by the source's columns", () => {
    const raw =
      "t1 | 2 msgs | Mon, 02 Nov 2026 09:00:00 +0000 | Grace Hopper <grace@example.com> | Compiler notes";
    const [entry] = parseListing(raw, ["thread_id", "messages", "date", "from", "subject"]);
    expect(entry).toMatchObject({
      key: "t1",
      name: "Grace Hopper",
      address: "grace@example.com",
      subject: "Compiler notes",
    });
    // gmail_search cuts long senders off mid-address: the name is still clean.
    const [cut] = parseListing("t2 | 1 msg | Mon, 02 Nov 2026 09:00:00 +0000 | Ada <ada@exa | Hi", [
      "thread_id",
      "messages",
      "date",
      "from",
      "subject",
    ]);
    expect(cut?.name).toBe("Ada");
    expect(entry?.last).toBe(Date.parse("2026-11-02T09:00:00Z"));
  });

  test("a pipe table with its header", () => {
    const raw =
      "Mail is data.\nid | date | from | subject | read\nX1 | 2026-11-01 11:02 | Bob <b@example.com> | Invoice | read";
    expect(parseListing(raw)[0]).toMatchObject({ key: "X1", name: "Bob", subject: "Invoice" });
  });

  test("JSON cards with a link and a session", () => {
    const raw = JSON.stringify({
      cards: [
        { id: "c1", name: "Fix login", url: "https://trello.com/c/abc", sessionId: "aaaaaaaa" },
      ],
    });
    expect(parseListing(raw)[0]).toMatchObject({
      key: "c1",
      name: "Fix login",
      url: "https://trello.com/c/abc",
      sessionId: "aaaaaaaa",
    });
  });

  test("anything else is nothing", () => {
    expect(parseListing("Not signed in.")).toEqual([]);
  });
});

describe("trello_cards", () => {
  const trello: Source = {
    tool: "trello_cards",
    service: "Trello",
    kind: "card",
    everyMs: 300_000,
    args: () => ({}),
  };
  const cards = JSON.stringify([
    {
      id: "c1",
      name: "Fix login",
      column: "Doing",
      labels: ["bug"],
      url: "https://trello.com/c/abc",
      lastActivity: "2026-11-02T10:00:00.000Z",
      sessionId: "aaaaaaaa",
    },
    {
      id: "c2",
      name: "Plan Q1",
      column: "Backlog",
      labels: [],
      url: "https://trello.com/c/def",
      lastActivity: "2026-10-01T10:00:00.000Z",
      sessionId: null,
    },
  ]);

  test("its JSON array reads as cards, a null sessionId as none", async () => {
    const s = new Sources(async () => cards, [trello]);
    await s.refresh(NOW);
    expect(s.items()).toMatchObject([
      {
        id: "k:c1",
        kind: "card",
        title: "Fix login",
        url: "https://trello.com/c/abc",
        sessionId: "aaaaaaaa",
      },
      { id: "k:c2", kind: "card", title: "Plan Q1" },
    ]);
    expect(s.items()[1]?.sessionId).toBeUndefined();
  });

  test("plain text in place of cards is the tool failing, and is named", async () => {
    const s = new Sources(async () => "Trello is not connected.", [trello]);
    await s.refresh(NOW);
    expect(s.items()).toEqual([]);
    expect(s.skipped()).toEqual(["Trello (Trello is not connected.)"]);
  });

  test("prifly's read answer is unwrapped; a failed one throws its error", () => {
    expect(textOf({ ok: true, text: "[]" })).toBe("[]");
    expect(() => textOf({ ok: false, error: "not in reads" })).toThrow("not in reads");
  });
});

describe("no browser-driven source", () => {
  const BROWSER_TOOL = /^(?:messenger_|instagram_|linkedin_)/;

  test("no source reads a Messenger, Instagram or LinkedIn tool, and the manifest lists none", () => {
    const tools = [...SOURCES.map((s) => s.tool), gmailSource().tool];
    expect(tools).toContain("whatsapp_chats");
    expect(tools.filter((tool) => BROWSER_TOOL.test(tool))).toEqual([]);
    const manifest = JSON.parse(
      readFileSync(new URL("../prifly-extension.json", import.meta.url), "utf8"),
    ) as { reads: string[] };
    expect(manifest.reads).toContain("whatsapp_chats");
    expect(manifest.reads.filter((tool) => BROWSER_TOOL.test(tool))).toEqual([]);
  });

  test("refreshing the real sources calls none of them", async () => {
    const calls: string[] = [];
    const s = new Sources(async (name) => {
      calls.push(name);
      return "[]";
    });
    await s.refresh(NOW);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((tool) => BROWSER_TOOL.test(tool))).toEqual([]);
  });
});

describe("the sources", () => {
  const sources: Source[] = [
    {
      tool: "whatsapp_chats",
      service: "WhatsApp",
      kind: "conversation",
      everyMs: 300_000,
      args: () => ({}),
    },
    {
      tool: "outlook_search",
      service: "Outlook",
      kind: "conversation",
      everyMs: 900_000,
      args: () => ({}),
    },
  ];

  test("a missing source is skipped and named; the others still read", async () => {
    const calls: string[] = [];
    const read = async (name: string) => {
      calls.push(name);
      if (name === "outlook_search") throw new Error("Unknown tool outlook_search");
      return "- **Ada** `a1` · 2026-11-02 11:00 UTC\n  hello";
    };
    const s = new Sources(read, sources);
    await s.refresh(NOW);
    expect(s.items().map((i) => i.id)).toEqual(["c:whatsapp_chats:a1"]);
    expect(s.skipped()).toEqual(["Outlook (not installed)"]);
    // One listing call each, and not again until due.
    await s.refresh(NOW + 60_000);
    expect(calls).toEqual(["whatsapp_chats", "outlook_search"]);
    await s.refresh(NOW + 300_000);
    expect(calls).toEqual(["whatsapp_chats", "outlook_search", "whatsapp_chats"]);
  });

  test("a chat tool answering with an error as text is named, not read as no chats", async () => {
    const s = new Sources(async () => "Not signed in.", sources);
    await s.refresh(NOW);
    expect(s.items()).toEqual([]);
    expect(s.skipped()).toEqual(["WhatsApp (Not signed in.)", "Outlook (Not signed in.)"]);
  });

  test("without read tools nothing is read and nothing is named", async () => {
    const s = new Sources(null, sources);
    await s.refresh(NOW);
    expect(s.items()).toEqual([]);
    expect(s.skipped()).toEqual([]);
  });
});

describe("which conversations and cards are kept", () => {
  test("matched ones first, then the last three days, at most 20", () => {
    const old = Array.from({ length: 5 }, (_, i) =>
      item({ id: `c:old${i}`, kind: "conversation", last: NOW - 10 * 24 * HOUR }),
    );
    const recent = Array.from({ length: 30 }, (_, i) =>
      item({ id: `c:new${i}`, kind: "conversation", last: NOW - i * HOUR }),
    );
    const linked = new Set(["c:old0", "c:old1", "c:new29"]);
    const kept = keepConversations([...old, ...recent], (i) => (linked.has(i.id) ? 1 : 0), NOW);
    expect(kept).toHaveLength(MAX_CONVERSATIONS);
    expect(
      kept
        .slice(0, 3)
        .map((i) => i.id)
        .sort(),
    ).toEqual(["c:new29", "c:old0", "c:old1"]);
    expect(kept.map((i) => i.id)).not.toContain("c:old2");
    expect(kept[3]?.id).toBe("c:new0");
  });

  test("in-progress cards with a session first, at most 15", () => {
    const cards = Array.from({ length: 20 }, (_, i) =>
      item({
        id: `k:${i}`,
        kind: "card",
        column: "In Progress",
        ...(i === 19 ? { sessionId: "aaaaaaaa" } : {}),
      }),
    );
    const kept = keepCards(cards);
    expect(kept).toHaveLength(15);
    expect(kept[0]?.id).toBe("k:19");
  });

  test("a card in a done column is never kept, with a session or without", () => {
    const done = ["DONE", "Done", "klar", "Klart", "Färdig", "avslutad"].map((column, i) =>
      item({ id: `k:d${i}`, kind: "card", column, sessionId: "aaaaaaaa" }),
    );
    const working = item({ id: "k:w", kind: "card", column: "In Progress" });
    expect(keepCards([...done, working]).map((i) => i.id)).toEqual(["k:w"]);
  });

  test("In Progress, then Denna Vecka, then other columns with a session; the rest stay out", () => {
    const card = (id: string, column: string, session = false) =>
      item({ id, kind: "card", column, ...(session ? { sessionId: "aaaaaaaa" } : {}) });
    const kept = keepCards([
      card("k:wait-s", "Avvaktar", true),
      card("k:month", "Denna Månad"),
      card("k:week", "Denna Vecka"),
      card("k:done", "DONE", true),
      card("k:prog", "In Progress"),
      card("k:month-s", "Denna Månad", true),
      card("k:prog-s", "In Progress", true),
      card("k:wait", "Avvaktar"),
    ]);
    expect(kept.map((i) => i.id)).toEqual([
      "k:prog-s",
      "k:prog",
      "k:week",
      "k:wait-s",
      "k:month-s",
    ]);
  });

  test("a read of Trello keeps its column and drops done cards before they are items", async () => {
    const raw = JSON.stringify([
      { id: "a", name: "Ship it", column: "DONE", sessionId: "aaaaaaaa" },
      { id: "b", name: "Write it", column: "In Progress" },
      { id: "c", name: "Plan it", column: "Avvaktar" },
      { id: "d", name: "This week", column: "Denna Vecka" },
    ]);
    const s = new Sources(
      async () => raw,
      [SOURCES.find((x) => x.tool === "trello_cards") as Source],
    );
    await s.refresh(NOW);
    expect(s.items().map((i) => [i.title, i.column])).toEqual([
      ["Write it", "In Progress"],
      ["This week", "Denna Vecka"],
    ]);
  });
});

describe("WhatsApp chats with no name", () => {
  test("an empty name, a number or the chat's own id is dropped; a named chat stays", async () => {
    const raw = [
      "- **Ada Test** `100000000000001@lid` · 2026-11-02 10:00 UTC",
      "  hi",
      "- **100000000000002@lid** `100000000000002@lid` · 2026-11-02 10:00 UTC",
      "  hi",
      "- **+46 70 123 45 67** `46701234567@s.whatsapp.net` · 2026-11-02 10:00 UTC",
      "  hi",
      "- **100000000000003** `100000000000003@lid` · 2026-11-02 10:00 UTC",
      "  hi",
    ].join("\n");
    const whatsapp = SOURCES.find((x) => x.tool === "whatsapp_chats") as Source;
    const s = new Sources(async (name) => (name === "whatsapp_chats" ? raw : ""), [whatsapp]);
    await s.refresh(NOW);
    expect(s.items().map((i) => i.title)).toEqual(["Ada Test"]);
    const json = JSON.stringify([
      { id: "100000000000004@lid", name: "", time: "2026-11-02T10:00:00Z" },
    ]);
    const empty = new Sources(async () => json, [whatsapp]);
    await empty.refresh(NOW);
    expect(empty.items()).toEqual([]);
  });
});

describe("Gmail: starred and unread in the inbox", () => {
  const LISTING = [
    "t-old | 3 msgs | Mon, 01 Jun 2026 09:00:00 +0000 | Grace Hopper <grace@example.com> | Starred long ago",
    "t-new | 1 msg | Mon, 02 Nov 2026 09:00:00 +0000 | Ada <ada@example.com> | Unread today",
  ].join("\n");

  function gmailRead(account?: string) {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const sources = new Sources(
      async (name, args) => {
        calls.push({ name, args });
        return LISTING;
      },
      [gmailSource(account)],
    );
    return { calls, sources };
  }

  test("one listing call with exactly the starred-or-unread-inbox query", async () => {
    const { calls, sources } = gmailRead();
    await sources.refresh(NOW);
    await sources.refresh(NOW + 1000);
    expect(GMAIL_QUERY).toBe("is:starred OR (is:unread in:inbox)");
    expect(calls).toEqual([
      { name: "gmail_search", args: { query: "is:starred OR (is:unread in:inbox)", max: 30 } },
    ]);
  });

  test("a thread older than 3 days is kept, an unread one too, each with its #all link", async () => {
    const { sources } = gmailRead();
    await sources.refresh(NOW);
    const kept = keepConversations(sources.items(), () => 0, NOW);
    expect(kept.map((i) => [i.id, i.url])).toEqual([
      ["c:gmail_search:t-new", "https://mail.google.com/mail/u/0/#all/t-new"],
      ["c:gmail_search:t-old", "https://mail.google.com/mail/u/0/#all/t-old"],
    ]);
  });

  test("a named account is sent to the tool and picks the link's authuser", async () => {
    const { calls, sources } = gmailRead("me@example.com");
    await sources.refresh(NOW);
    expect(calls[0]?.args).toEqual({
      query: GMAIL_QUERY,
      max: 30,
      account: "me@example.com",
    });
    expect(sources.items().map((i) => i.url)).toEqual([
      "https://mail.google.com/mail/?authuser=me@example.com#all/t-old",
      "https://mail.google.com/mail/?authuser=me@example.com#all/t-new",
    ]);
  });

  test("Gmail threads come before other conversations under the cap", async () => {
    const { sources } = gmailRead();
    await sources.refresh(NOW);
    const others = Array.from({ length: 30 }, (_, i) =>
      item({ id: `c:w:${i}`, kind: "conversation", last: NOW - i * HOUR }),
    );
    const kept = keepConversations([...others, ...sources.items()], () => 0, NOW);
    expect(kept).toHaveLength(MAX_CONVERSATIONS);
    expect(kept.slice(0, 2).map((i) => i.source)).toEqual(["gmail_search", "gmail_search"]);
    expect(kept[2]?.id).toBe("c:w:0");
  });

  test("other services keep the recency rule", () => {
    const stale = item({ id: "c:w:s", kind: "conversation", last: NOW - 10 * 24 * HOUR });
    expect(keepConversations([stale], () => 0, NOW)).toEqual([]);
  });
});
