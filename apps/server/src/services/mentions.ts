// @mentions of people. Someone in the channel gets a notification (nothing wakes); someone in the
// workspace who isn't here can't see the post, so the sender is told instead. You never notify yourself.
import type { Post } from "@innbot/shared";
import { bus } from "../lib/bus";
import { actor } from "../lib/tenant";
import { truncate } from "../lib/ids";
import { listPeople, parsePeopleMentions } from "./people";
import { peopleIn, systemNote } from "./channels";

type Ch = Parameters<typeof peopleIn>[0][number] & { slug: string | null; title: string };

/** People a message @mentions: those in the channel, and the names of those who aren't. */
export const peopleMentioned = async (ch: Ch, text: string) => {
  if (!text.includes("@")) return { here: [] as string[], outside: [] as string[] };
  const people = (await listPeople()).filter((p) => !p.isYou);
  const ids = parsePeopleMentions(text, people);
  if (!ids.length) return { here: [] as string[], outside: [] as string[] };
  const inChannel = new Set((await peopleIn([ch])).get(ch.id) ?? []);
  return {
    here: ids.filter((id) => inChannel.has(id)),
    outside: people.filter((p) => ids.includes(p.id) && !inChannel.has(p.id)).map((p) => p.name),
  };
};

/** "X mentioned you in #launch", to each person mentioned. */
export const notifyMentioned = (ch: Ch, post: Pick<Post, "id" | "text" | "mentionUserIds">, from: string) => {
  const where = ch.kind === "topic" ? `#${ch.slug}` : ch.title;
  for (const userId of post.mentionUserIds ?? []) {
    bus.publishTo({ orgId: actor().orgId, userId }, { type: "notify", kind: "mention", title: `${from} mentioned you in ${where}`, body: truncate(post.text, 140), channelId: ch.id, refId: post.id });
  }
};

/** Tells the channel that people mentioned from outside it weren't notified. */
export const noteOutside = async (ch: Ch, names: string[]) => {
  if (!names.length) return;
  const who = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const verb = names.length === 1 ? "isn't" : "aren't";
  await systemNote(ch.id, `${who} ${verb} in this channel, so they weren't notified.${ch.kind === "topic" ? " Invite them from the people button in the header." : ""}`);
};
