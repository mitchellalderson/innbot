// People in the workspace (accounts phase 2), for channel members, invites and names on posts. Loaded
// once per session and refreshed when someone is invited.
import { create } from "zustand";
import type { Person } from "@innbot/shared";
import { api } from "../lib/api";

export const usePeople = create<{ people: Person[] | null; byId: Record<string, Person> }>(() => ({ people: null, byId: {} }));

let loading: Promise<void> | null = null;
export const loadPeople = (force = false) => {
  if (loading && !force) return loading;
  loading = api
    .people()
    .then((people) => usePeople.setState({ people, byId: Object.fromEntries(people.map((p) => [p.id, p])) }))
    .catch(() => {
      loading = null;
    });
  return loading;
};
