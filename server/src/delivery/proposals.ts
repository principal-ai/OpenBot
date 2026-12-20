/**
 * What a token has asked its person to create, until they answer.
 *
 * A token with "can propose" files a Bot to create, an MCP server to add, or new instructions,
 * more tools, a model, a computer of its own or an audience for a Bot it already reaches. Nothing is made or changed here.
 * The person sees the proposal in Settings and answers it in the app, which calls the same endpoint a
 * person's own click would. This store only keeps the question and the answer, and bounds how much a
 * token can ask: a leaked token can fill the inbox, never the account.
 */
import { randomUUID } from "node:crypto";
import { and, asc, count, eq, gt, lt } from "drizzle-orm";
import type { Database } from "../db/client";
import { tokenProposals } from "../db/schema/api-tokens";

/** Proposals one person may have waiting at once. */
export const PENDING_PER_PERSON = 10;
/** Proposals one token may file in a day. */
export const PER_TOKEN_PER_DAY = 20;
/** A proposal nobody answers lapses after this long, so an old ask is not approved by accident. */
export const PROPOSAL_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;

export type ProposalKind =
  | "bot"
  | "mcp_server"
  | "bot_edit"
  | "bot_tools"
  | "bot_model"
  | "bot_isolated"
  | "bot_browser"
  | "bot_delete"
  | "bot_audience";
export type ProposalStatus = "pending" | "approved" | "declined" | "expired";

export type Proposal = {
  id: string;
  kind: ProposalKind;
  payload: Record<string, unknown>;
  status: ProposalStatus;
  result: Record<string, unknown> | null;
  createdAt: string;
  resolvedAt: string | null;
};

export type ProposalStore = ReturnType<typeof createProposalStore>;

type Row = typeof tokenProposals.$inferSelect;
const view = (row: Row): Proposal => ({
  id: row.id,
  kind: row.kind,
  payload: row.payload,
  status: row.status,
  result: row.result,
  createdAt: row.createdAt.toISOString(),
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
});

export function createProposalStore(
  database: Database,
  options: { now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());

  /** Lapses the person's waiting proposals that are too old. Done on every read, so no clock job. */
  async function lapse(userId: string) {
    await database
      .update(tokenProposals)
      .set({ status: "expired", resolvedAt: now() })
      .where(
        and(
          eq(tokenProposals.userId, userId),
          eq(tokenProposals.status, "pending"),
          lt(
            tokenProposals.createdAt,
            new Date(now().getTime() - PROPOSAL_DAYS * DAY_MS),
          ),
        ),
      );
  }

  return {
    /** The new proposal, or why it was refused. */
    async create(
      userId: string,
      tokenId: string,
      input: { kind: ProposalKind; payload: Record<string, unknown> },
    ): Promise<
      | { ok: true; proposal: Proposal }
      | { ok: false; reason: "too_many_waiting" | "too_many_today" }
    > {
      await lapse(userId);
      const [waiting] = await database
        .select({ n: count() })
        .from(tokenProposals)
        .where(
          and(
            eq(tokenProposals.userId, userId),
            eq(tokenProposals.status, "pending"),
          ),
        );
      if ((waiting?.n ?? 0) >= PENDING_PER_PERSON)
        return { ok: false, reason: "too_many_waiting" };
      const [today] = await database
        .select({ n: count() })
        .from(tokenProposals)
        .where(
          and(
            eq(tokenProposals.tokenId, tokenId),
            gt(tokenProposals.createdAt, new Date(now().getTime() - DAY_MS)),
          ),
        );
      if ((today?.n ?? 0) >= PER_TOKEN_PER_DAY)
        return { ok: false, reason: "too_many_today" };
      const [row] = await database
        .insert(tokenProposals)
        .values({
          id: randomUUID(),
          userId,
          tokenId,
          kind: input.kind,
          payload: input.payload,
          createdAt: now(),
        })
        .returning();
      if (!row) throw new Error("The proposal was not saved.");
      return { ok: true, proposal: view(row) };
    },

    /** The person's waiting proposals, oldest first, so they are answered in the order they were asked. */
    async pending(userId: string): Promise<Proposal[]> {
      await lapse(userId);
      const rows = await database
        .select()
        .from(tokenProposals)
        .where(
          and(
            eq(tokenProposals.userId, userId),
            eq(tokenProposals.status, "pending"),
          ),
        )
        .orderBy(asc(tokenProposals.createdAt));
      return rows.map(view);
    },

    /** One proposal, for the person it is for, or for the token that filed it. */
    async find(
      userId: string,
      id: string,
      tokenId?: string,
    ): Promise<Proposal | null> {
      await lapse(userId);
      const [row] = await database
        .select()
        .from(tokenProposals)
        .where(
          and(
            eq(tokenProposals.id, id),
            eq(tokenProposals.userId, userId),
            ...(tokenId ? [eq(tokenProposals.tokenId, tokenId)] : []),
          ),
        );
      return row ? view(row) : null;
    },

    /** Records the person's answer. False when it was not waiting, so an answer is never overwritten. */
    async resolve(
      userId: string,
      id: string,
      answer: {
        status: "approved" | "declined";
        result: Record<string, unknown>;
      },
    ): Promise<boolean> {
      const done = await database
        .update(tokenProposals)
        .set({
          status: answer.status,
          result: answer.result,
          resolvedAt: now(),
        })
        .where(
          and(
            eq(tokenProposals.id, id),
            eq(tokenProposals.userId, userId),
            eq(tokenProposals.status, "pending"),
          ),
        )
        .returning({ id: tokenProposals.id });
      return done.length > 0;
    },
  };
}
