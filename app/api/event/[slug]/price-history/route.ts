
import { NextResponse } from "next/server";
import { findEventBySlug } from "@/lib/polymarket-event";

export const dynamic = "force-dynamic";

type HistoryPoint = {
  t: number;
  p: number;
};

type PriceHistoryResponse = {
  updatedAt: string;
  away: {
    label: string;
    tokenId?: string;
    history: HistoryPoint[];
  };
  home: {
    label: string;
    tokenId?: string;
    history: HistoryPoint[];
  };
  error?: string;
};

type PolymarketHistoryResponse = {
  data?: {
    timestamp: number;
    price: number;
    resolution_seconds?: number;
  }[];
};

const HISTORY_WINDOW_SECONDS = 4 * 60 * 60;
const STEP_SECONDS = 5 * 60;

async function fetchTokenHistory(tokenId?: string): Promise<HistoryPoint[]> {
  if (!tokenId) return [];

  const nowSeconds = Math.floor(Date.now() / 1000);
  const startTs = nowSeconds - HISTORY_WINDOW_SECONDS;

  const url = new URL(
    "https://data-api.polymarket.com/v2/prices-history"
  );

  url.searchParams.set("token_id", tokenId);
  url.searchParams.set("start", String(startTs));
  url.searchParams.set("end", String(nowSeconds));
  url.searchParams.set("bucket_seconds", String(STEP_SECONDS));

  const res = await fetch(url.toString(), {
    cache: "no-store",
  });

  if (!res.ok) {
    console.error(
      `[Polymarket History] Failed for token ${tokenId}: ${res.status}`
    );
    return [];
  }

  const response: PolymarketHistoryResponse = await res.json();
  const history = Array.isArray(response?.data) ? response.data : [];

  return history
    .map((item) => ({
      t: Number(item.timestamp),
      p: Number(item.price),
    }))
    .filter(
      (item) =>
        Number.isFinite(item.t) &&
        Number.isFinite(item.p) &&
        item.t >= startTs &&
        item.t <= nowSeconds &&
        item.p >= 0 &&
        item.p <= 1
    )
    .sort((a, b) => a.t - b.t);
}

function buildTimeGrid(
  startTs: number,
  endTs: number,
  stepSeconds: number
): number[] {
  const grid: number[] = [];

  for (let t = startTs; t <= endTs; t += stepSeconds) {
    grid.push(t);
  }

  if (grid.length === 0 || grid[grid.length - 1] !== endTs) {
    grid.push(endTs);
  }

  return grid;
}

function normalizeHistoryToGrid(
  rawHistory: HistoryPoint[],
  grid: number[]
): HistoryPoint[] {
  if (grid.length === 0 || rawHistory.length === 0) {
    return [];
  }

  const sorted = [...rawHistory].sort((a, b) => a.t - b.t);

  let historyIndex = 0;
  let lastKnownPrice: number | null = null;
  const firstKnownPrice = sorted[0].p;

  return grid.map((gridTs) => {
    while (
      historyIndex < sorted.length &&
      sorted[historyIndex].t <= gridTs
    ) {
      lastKnownPrice = sorted[historyIndex].p;
      historyIndex += 1;
    }

    return {
      t: gridTs,
      p: lastKnownPrice ?? firstKnownPrice,
    };
  });
}

function deriveComplementHistory(
  history: HistoryPoint[]
): HistoryPoint[] {
  return history.map((point) => ({
    t: point.t,
    p: Math.max(0, Math.min(1, 1 - point.p)),
  }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const game = await findEventBySlug(slug);

    if (!game) {
      return NextResponse.json(
        {
          updatedAt: new Date().toISOString(),
          away: { label: "Away", history: [] },
          home: { label: "Home", history: [] },
          error: "Event not found",
        } satisfies PriceHistoryResponse,
        { status: 404 }
      );
    }

    const awayTokenId = game.outcome_token_ids?.away;
    const homeTokenId = game.outcome_token_ids?.home;

    const [awayRawHistory, homeRawHistory] = await Promise.all([
      fetchTokenHistory(awayTokenId),
      fetchTokenHistory(homeTokenId),
    ]);

    const nowSeconds = Math.floor(Date.now() / 1000);
    const startTs = nowSeconds - HISTORY_WINDOW_SECONDS;

    const grid = buildTimeGrid(
      startTs,
      nowSeconds,
      STEP_SECONDS
    );

    let awayHistory = normalizeHistoryToGrid(
      awayRawHistory,
      grid
    );

    let homeHistory = normalizeHistoryToGrid(
      homeRawHistory,
      grid
    );

    if (awayRawHistory.length > 0 && homeRawHistory.length === 0) {
      homeHistory = deriveComplementHistory(awayHistory);
    }

    if (homeRawHistory.length > 0 && awayRawHistory.length === 0) {
      awayHistory = deriveComplementHistory(homeHistory);
    }

    console.log("[Polymarket History]", {
      slug,
      awayTokenId,
      homeTokenId,
      awayPoints: awayRawHistory.length,
      homePoints: homeRawHistory.length,
    });

    return NextResponse.json({
      updatedAt: new Date().toISOString(),
      away: {
        label: game.away_team,
        tokenId: awayTokenId,
        history: awayHistory,
      },
      home: {
        label: game.home_team,
        tokenId: homeTokenId,
        history: homeHistory,
      },
    } satisfies PriceHistoryResponse);
  } catch (error) {
    console.error("[Polymarket History] Error:", error);

    return NextResponse.json(
      {
        updatedAt: new Date().toISOString(),
        away: { label: "Away", history: [] },
        home: { label: "Home", history: [] },
        error: error instanceof Error ? error.message : "Fetch failed",
      } satisfies PriceHistoryResponse,
      { status: 500 }
    );
  }
}