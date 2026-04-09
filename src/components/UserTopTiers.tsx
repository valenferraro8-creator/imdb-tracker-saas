"use client";

import Image from "next/image";
import { useMemo, useState } from "react";

export type UserTopTierItem = {
  id: string | number;
  title: string;
  year?: number;
  posterUrl: string;
  reason: string;
};

type UserTopTiersProps = {
  items: UserTopTierItem[];
  locale?: "es" | "en";
  className?: string;
};

const COPY = {
  es: {
    heading: "Top 5 favoritos",
    subtitle: "Una selección personal",
    reasonLabel: "Por qué es mi favorita",
    empty: "Todavía no hay favoritos para mostrar.",
  },
  en: {
    heading: "Top 5 favorites",
    subtitle: "A personal selection",
    reasonLabel: "Why it's my favorite",
    empty: "There are no favorites to show yet.",
  },
} as const;

export default function UserTopTiers({
  items,
  locale = "es",
  className = "",
}: UserTopTiersProps) {
  const [activeTouchId, setActiveTouchId] = useState<string | number | null>(null);
  const content = COPY[locale] ?? COPY.es;
  const topFive = useMemo(() => items.slice(0, 5), [items]);

  if (!topFive.length) {
    return (
      <section className={`rounded-2xl border border-white/10 bg-slate-950/70 p-5 ${className}`}>
        <h2 className="text-xl font-semibold tracking-tight text-slate-100">{content.heading}</h2>
        <p className="mt-1 text-sm text-slate-400">{content.empty}</p>
      </section>
    );
  }

  return (
    <section className={`rounded-2xl border border-white/10 bg-slate-950/70 p-5 ${className}`}>
      <div className="mb-4">
        <h2 className="text-xl font-semibold tracking-tight text-slate-100">{content.heading}</h2>
        <p className="text-sm text-slate-400">{content.subtitle}</p>
      </div>

      <div className="flex flex-col gap-4">
        {topFive.map((item, index) => {
          const rank = index + 1;
          const isTouchOpen = activeTouchId === item.id;

          return (
            <article
              key={item.id}
              className="group relative overflow-hidden rounded-2xl border border-white/10 bg-slate-900/50 shadow-[0_10px_35px_-18px_rgba(0,0,0,0.9)] transition-all duration-300 hover:-translate-y-0.5 hover:border-amber-300/35 hover:shadow-[0_18px_45px_-16px_rgba(245,197,24,0.25)]"
              onClick={() => {
                // Mobile fallback: tap once to reveal note, tap again to close.
                setActiveTouchId((prev) => (prev === item.id ? null : item.id));
              }}
            >
              <div className="relative aspect-[2/3] w-full">
                <Image
                  src={item.posterUrl}
                  alt={item.title}
                  fill
                  sizes="(max-width: 768px) 100vw, 420px"
                  className="object-cover"
                  priority={rank <= 2}
                />

                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/20 to-transparent" />

                <div className="absolute left-3 top-3 rounded-full border border-amber-300/45 bg-slate-950/75 px-2.5 py-1 text-xs font-semibold text-amber-200 backdrop-blur">
                  #{rank}
                </div>

                <div className="absolute bottom-0 left-0 right-0 p-3">
                  <h3 className="line-clamp-2 text-base font-semibold text-slate-100">
                    {item.title}
                    {item.year ? ` (${item.year})` : ""}
                  </h3>
                </div>

                <div
                  className={[
                    "absolute inset-0 flex items-end bg-slate-950/80 p-4 transition-opacity duration-300",
                    "opacity-0 group-hover:opacity-100",
                    isTouchOpen ? "opacity-100" : "",
                  ].join(" ")}
                >
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.14em] text-amber-200/90">
                      {content.reasonLabel}
                    </p>
                    <p className="mt-2 line-clamp-5 text-sm leading-relaxed text-slate-200">{item.reason}</p>
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

