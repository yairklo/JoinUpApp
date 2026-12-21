"use client";

import { SignInButton, useAuth } from "@clerk/nextjs";
import { useEffect, useState } from "react";

type Options = {
  requireClaimApproval: boolean;
  players: { participantId: string; name: string }[];
};

async function post(action: string, bearer: string | null, body: object) {
  if (!bearer) throw new Error();
  const res = await fetch(
    `${process.env.NEXT_PUBLIC_API_URL || ""}/api/roster/${action}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) throw new Error();
  return res.json();
}

function invitation() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  return {
    gameId: params.get("gameId"),
    token: params.get("token"),
    participantId: params.get("participantId") || undefined,
  };
}

export default function ClaimPage() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const [state, setState] = useState("ready");
  const [link, setLink] = useState("");
  const [options, setOptions] = useState<Options>();
  useEffect(() => setLink(window.location.href), []);
  useEffect(() => {
    if (!isSignedIn) return;
    let active = true;
    getToken()
      .then((t) => post("claim_options", t, invitation()))
      .then((data) => {
        if (active) setOptions(data);
      })
      .catch(() => {
        if (active) setState("error");
      });
    return () => {
      active = false;
    };
  }, [getToken, isSignedIn]);

  async function claim(participantId: string) {
    setState("sending");
    try {
      const result = await post("request_claim", await getToken(), {
        ...invitation(),
        participantId,
        idempotencyKey: crypto.randomUUID(),
      });
      window.history.replaceState(null, "", "/claim");
      setState(result.state);
    } catch {
      setState("error");
    }
  }

  return (
    <main dir="rtl" className="mx-auto max-w-md p-8 text-center">
      <h1 className="mb-4 text-xl font-bold">קישור מקום שמור במשחק</h1>
      {!isLoaded || !link ? (
        "טוען…"
      ) : !isSignedIn ? (
        <SignInButton mode="modal" forceRedirectUrl={link}>
          <button>התחברות ל־JoinUp</button>
        </SignInButton>
      ) : state === "CLAIMED" ? (
        <p>המקום קושר לחשבון שלך בהצלחה.</p>
      ) : state === "PENDING" ? (
        <p>הבקשה נשלחה לאישור מנהל המשחק.</p>
      ) : state === "error" ? (
        <p role="alert">
          לא ניתן לקשר את המקום. ודאו שהקישור עדיין בתוקף ושאינכם רשומים כבר
          למשחק.
        </p>
      ) : !options ? (
        "טוען…"
      ) : !options.players.length ? (
        "אין מקומות שמורים לקישור"
      ) : (
        <>
          <p>
            {options.requireClaimApproval
              ? "בחרו את השם שלכם לשליחת בקשה למנהל."
              : "בחרו את השם שלכם לקישור מיידי לחשבון."}
          </p>
          {options.players.map((p) => (
            <button
              key={p.participantId}
              className="mt-4 w-full rounded-lg bg-green-800 px-4 py-2 text-white"
              disabled={state === "sending"}
              onClick={() => claim(p.participantId)}
            >
              {p.name}
            </button>
          ))}
        </>
      )}
    </main>
  );
}
