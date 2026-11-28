"use client";

import { useEffect, useState } from "react";
import { Library } from "@/components/Library";
import { Login } from "@/components/Login";

export default function Page() {
  const [auth, setAuth] = useState<"loading" | "out" | "in">("loading");

  useEffect(() => {
    fetch("/api/me").then((r) => setAuth(r.ok ? "in" : "out")).catch(() => setAuth("out"));
  }, []);

  if (auth === "loading") {
    return (
      <div className="grid min-h-dvh place-items-center bg-bg">
        <span className="size-6 animate-spin rounded-full border-2 border-label-3 border-t-label-2" aria-label="Loading" />
      </div>
    );
  }
  if (auth === "out") return <Login onDone={() => setAuth("in")} />;
  return <Library onSignedOut={() => setAuth("out")} />;
}
