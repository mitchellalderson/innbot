// Proactive help: routine offers, "New topic?" hints, and the presence ping behind the away brief.
import { Hono } from "hono";
import { send, AWAY_BRIEF } from "../inngest/client";
import { localDay } from "../lib/schedule";
import { me, ws } from "../lib/tenant";
import {
  acceptRoutineOffer,
  acceptTopicShift,
  dismissRoutineOffer,
  dismissTopicShift,
  getRoutineOffer,
  getTopicShift,
  notePresence,
} from "../services/proactive";
import { getSettings } from "../services/settings";

export const proactiveApi = new Hono()
  .get("/routine-offers/:id", async (c) => c.json(await getRoutineOffer(c.req.param("id"))))
  .post("/routine-offers/:id/accept", async (c) => c.json(await acceptRoutineOffer(c.req.param("id"))))
  .post("/routine-offers/:id/dismiss", async (c) => c.json(await dismissRoutineOffer(c.req.param("id"))))
  .get("/topic-shifts/:id", async (c) => c.json(await getTopicShift(c.req.param("id"))))
  .post("/topic-shifts/:id/accept", async (c) => c.json(await acceptTopicShift(c.req.param("id"))))
  .post("/topic-shifts/:id/dismiss", async (c) => c.json(await dismissTopicShift(c.req.param("id"))))
  // The app pings when it opens, when it becomes visible again, and every few minutes while visible.
  .post("/presence", async (c) => {
    const now = new Date();
    const since = await notePresence(now);
    if (since) {
      const day = localDay(now, (await getSettings()).timezone);
      await send({ name: AWAY_BRIEF, data: { since: since.toISOString(), day }, id: `away-${ws()}-${me()}-${day}` });
    }
    return c.json({ ok: true, brief: !!since });
  });
