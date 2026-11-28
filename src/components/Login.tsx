"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Icon } from "./Icon";
import { Segmented } from "./Segmented";

type Mode = "login" | "signup";

export function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [invite, setInvite] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [cfg, setCfg] = useState({ signup: true, invite: false });

  useEffect(() => { api<{ signup: boolean; invite: boolean }>("/api/signup").then(setCfg).catch(() => {}); }, []);

  const signup = mode === "signup";
  const switchMode = (m: Mode) => { setMode(m); setErr(""); setPw(""); setPw2(""); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    if (signup && pw.length < 8) return setErr("Use at least 8 characters for your password.");
    if (signup && pw !== pw2) return setErr("The passwords don’t match.");
    setBusy(true);
    try {
      await api(signup ? "/api/signup" : "/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: pw, invite }),
      });
      onDone();
    } catch (e) {
      setErr((e as { status?: number }).status === 401 ? "The email or password is incorrect." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const input = "t-body h-11 w-full bg-transparent outline-none placeholder:text-label-3";

  return (
    <main className="pt-safe pb-safe flex min-h-dvh flex-col bg-grouped">
      <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center px-5 py-10">
        <div className="anim-pop mb-9 flex flex-col items-center text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="mb-5 size-[76px] rounded-[18px] shadow-[0_6px_20px_rgba(0,0,0,0.18)]" />
          <h1 className="t-large-title">{signup ? "Create Account" : "Vault"}</h1>
          <p className="t-subhead mt-1.5 max-w-[280px] text-label-2">
            {signup ? "Your photos and videos stay private to your account." : "Sign in to see your photos and videos."}
          </p>
        </div>

        {cfg.signup && (
          <Segmented className="mb-6" value={mode} onChange={switchMode}
            options={[{ value: "login", label: "Sign In" }, { value: "signup", label: "Create Account" }]} />
        )}

        <form onSubmit={submit} noValidate>
          <div className="overflow-hidden rounded-[10px] bg-cell">
            <label className="flex items-center gap-3 pl-4 pr-3">
              <span className="sr-only">Email</span>
              <input type="email" inputMode="email" autoComplete="username" autoCapitalize="none" autoCorrect="off"
                spellCheck={false} placeholder="Email" required value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
            </label>
            <div className="ml-4 h-[0.5px] bg-sep" />
            <label className="flex items-center gap-1 pl-4 pr-1.5">
              <span className="sr-only">Password</span>
              <input type={showPw ? "text" : "password"} autoComplete={signup ? "new-password" : "current-password"}
                placeholder={signup ? "Password" : "Password"} required value={pw} onChange={(e) => setPw(e.target.value)} className={input} />
              <button type="button" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? "Hide password" : "Show password"}
                className="press grid size-9 shrink-0 place-items-center text-label-3">
                <Icon name={showPw ? "eyeSlash" : "eye"} size={20} />
              </button>
            </label>
            {signup && (
              <>
                <div className="ml-4 h-[0.5px] bg-sep" />
                <label className="flex items-center pl-4 pr-3">
                  <span className="sr-only">Confirm password</span>
                  <input type={showPw ? "text" : "password"} autoComplete="new-password" placeholder="Confirm Password"
                    required value={pw2} onChange={(e) => setPw2(e.target.value)} className={input} />
                </label>
              </>
            )}
            {signup && cfg.invite && (
              <>
                <div className="ml-4 h-[0.5px] bg-sep" />
                <label className="flex items-center pl-4 pr-3">
                  <span className="sr-only">Invite code</span>
                  <input type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="Invite Code"
                    required value={invite} onChange={(e) => setInvite(e.target.value)} className={input} />
                </label>
              </>
            )}
          </div>

          <p className={`t-footnote mt-2 min-h-[18px] px-4 ${err ? "text-red" : "text-label-2"}`} role={err ? "alert" : undefined}>
            {err || (signup ? "At least 8 characters." : " ")}
          </p>

          <button disabled={busy || !email || !pw}
            className="press t-headline mt-5 flex h-[50px] w-full items-center justify-center gap-2 rounded-[12px] bg-tint text-white disabled:opacity-40">
            {busy && <span className="size-[18px] animate-spin rounded-full border-2 border-white/40 border-t-white" />}
            {signup ? "Create Account" : "Sign In"}
          </button>
        </form>

        <p className="t-footnote mt-8 flex items-center justify-center gap-1.5 text-label-2">
          <Icon name="lock" size={14} strokeWidth={2} />
          {cfg.signup ? "Each account sees only its own uploads." : "New accounts are currently closed."}
        </p>
      </div>
    </main>
  );
}
