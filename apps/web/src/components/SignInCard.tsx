// App-wide sign-in card (§10.3): it is about the browser, not one conversation.
import { ExternalLink, LogIn } from "lucide-react";
import { useApp } from "../store/app";
import { callGap } from "../lib/api";
import { Button } from "./ui";

export function SignInCard() {
  const list = useApp((s) => s.signIns);
  const first = list[0];
  if (!first) return null;
  const done = () => {
    void callGap("answerSignIn", { params: { id: first.id } }).catch(() => undefined);
    useApp.setState((s) => ({ signIns: s.signIns.filter((x) => x.id !== first.id) }));
  };
  const more = first.waiting + list.length - 1;
  return (
    <div className="fixed left-1/2 top-4 z-dialog w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-lg border-[1.5px] border-waiting bg-surface-1 p-4 fade-in" role="alertdialog" aria-label={`Sign in to ${first.service}`}>
      <div className="flex items-center gap-2">
        <LogIn size={16} strokeWidth={1.5} className="text-muted" />
        <p className="font-medium text-text">Sign in to {first.service}</p>
      </div>
      <p className="mt-1 text-sm text-muted">An agent needs you to sign in in the browser. It carries on once you're done.</p>
      {more > 0 && <p className="mt-1 text-sm text-waiting-text">{more} more waiting</p>}
      <div className="mt-3 flex gap-2">
        <a className="btn btn-primary" href={first.url} target="_blank" rel="noreferrer noopener">
          Open sign-in page
          <ExternalLink size={14} strokeWidth={1.75} />
        </a>
        <Button variant="secondary" onClick={done}>
          I've signed in
        </Button>
        <Button variant="ghost" onClick={done}>
          Not now
        </Button>
      </div>
    </div>
  );
}
