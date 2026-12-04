# RCI Market Tracker

A local dashboard for the RO Classic Idle Mercado Central: the whole market, your own listings, and your sales.
It needs no browser extension and no installs beyond Node (already on this PC).

## Daily use

1. Double-click `Start-MarketTracker.bat` in the project folder. The dashboard opens at <http://127.0.0.1:8777>.
2. In the game tab, click the **RCI Sync** bookmark. The dashboard tab receives the data and refreshes (about 1 minute).

The first time, open **Sync & config** in the dashboard and drag the **RCI Sync** button to the bookmarks bar
(Ctrl+Shift+B shows the bar). If Chrome blocks the popup, allow pop-ups for `play.roclassicidle.com.br`.

## What a sync collects

| Data | Source | Notes |
|---|---|---|
| Whole market list (~2,000 items): lowest price, 7-day average, listings, sales in 7 days | `rmt/mercado/agrupado` | One snapshot per sync, so price trends build up over time |
| Your listings (active, sold, cancelled) with refine, cards and runes | Mercado > Gerenciar endpoint | |
| Your market history (sales with timestamps and net value, purchases, cancellations) | `.../minhas/historico` | This is the sales record; the mail reader is optional |
| Per-item detail for your active listings, favourites and items you sold | `rmt/mercado/item/{id}` + `/variacao` | Plain stock by refine, every runed/carded listing, order book, 30 days of daily prices |
| Mail (optional, off by default) | Correio window | Clicks through each message; turn on in Sync & config |

The sync reuses the session the game already has open (it reads the game's own API calls) and never saves your login.
Calls are spaced 350 ms apart by default (adjustable).

## How "my listings" are judged

For each active listing, the competition is other active listings of the same item and refine:

- **Menor similar**: cheapest listing with the same cards and the same rune stats at equal or higher values.
  This is what a buyer would pick instead of yours, and it decides "mais barato" / "N similares mais baratos".
- **Menor sem runa / com runas**: cheapest plain copy and cheapest copy with any runes, for context.
- **Sugestão**: 1 zeny under the cheapest similar listing.

## Rune study and price model (Runas tab)

Once a day (setting: "Intervalo do estudo"), the sync also reads every runed/carded listing of every equipment item
with offers (~500 items, ~13k listings, about 3 extra minutes). `model.mjs` fits one model per equipment slot:

    log(price) = slot mean + item base + Σ rune effect × log(1 + rune value) + refine + card

- Rune values enter as log(1 + value), so each extra point is worth a bit less and stacked/high rolls don't explode.
  Fair values are also capped at the highest current ask of that item. Slots with under 300 listings are flagged ⚠.

- The item base is learned per item, so rune effects come from comparing listings of the same item.
- Fitted as an expectile regression (τ = 0.35), so it follows the competitive lower part of the asks, not overpriced ones.
- Listings that vanish between two studies are probably sales. The item's trade counter says how many of them
  really sold, and a match with the item's last sale price confirms one. Those rows weigh more, and they also
  calibrate the price sensitivity `k` used by the simulator (assumed 2.5 until ~200 samples exist).
- Sales far below the item's current asks (gifts, 1-zeny transfers) are ignored.

## Launch date

The server launched on 2026-11-20 (setting `launchDate`). Anything earlier is beta economy: sales, history events,
sold/cancelled listings, daily price history and mail from before that date are kept on disk but ignored by every
view and by the model's training and calibration.

## Rune ranking (Análise → Slots e runas)

Per slot, runes are ranked by **value × demand**: the model's premium at a typical roll × (real sell-through when 5+
real sales with that rune are known; otherwise the share of its stock NOT sitting unsold for 3+ days). Also shown:
listings where it is the **only** rune and their median price as a multiple of the plain item (the cleanest price of
a single stat), the premium at a high roll, and a "how many runes" table (asking prices: 1 rune ≈ ×3, 2 ≈ ×4,
3 ≈ ×19, 4+ ≈ ×73 the plain item for accessories at the first study). Real sales come from the watch mode, listings
that vanish between studies, and your own sales; they grow every cycle. Lab candidates also need rune demand ≥ 0.4.

## Watch mode: what actually sells

Asking prices are not sales. After a sync, the script keeps running in the game tab (default every 60 minutes,
setting "Vigia de vendas"; keep the game tab and the dashboard tab open). Each cycle it re-reads the market list; for
every item whose last sale or trade count changed it re-reads that item's runed listings. The listing that vanished
at the last-sale price is the one that sold, so the record ("tape") gets the real price **and** the runes.
Only the last sale per item per interval can be identified; extra sales in the same interval are counted, not identified.

Real sales feed the pricing in three ways:
- Identified sales train the rune model with 8× the weight of an ask.
- Fair value is capped at 3× the item’s real-sale evidence (7-day average sale, last sale, detected sales).
- Fair value is capped by **substitutes**: the cheapest listing of any comparable item in the same slot (base value
  within ±50%) with the same runes or better, scaled by base value. A glove competes with rings and earrings.

The **Slots** tab shows, per slot: every item competing there with its sell-through (sales ÷ (sales + listings)),
days of stock, real average sale and last sale; each rune's premium, the cheapest current offer at typical/high
value across the whole slot, and how many sales with that rune were detected.

## Suggested prices (Meus anúncios) and simulator (Estratégia)

Sell rate of one listing: `h(p) = h0 · (p / F)^(-k)` per day, where `F` is the fair value (rune model for gear, 7-day
average otherwise) and `h0` = item sales per day ÷ active listings. Above the cheapest similar listing the rate is cut
to 30%. Chance of selling within H days = `1 − e^(−h·H)`.

- **Sugerido**: highest price that still sells within your patience (3/7/14/30 days) at the target chance (50/70/90%),
  never below 60% of fair value ("lento" marks items that can't reach it).
- **Simulador**: curves of chance and expected value by price for any of your listings or a custom item + runes.
  Expected value = 95% · price · chance + (1 − chance) · value of keeping the item.
- **Oportunidades**: runed listings asking far below fair value, with profit after the 5% fee.

## Calibration against your own sales

Your runed-item sales are checked against the model: sold price ÷ fair value. The geometric mean of that ratio
(shrunk toward 1 with weight n / (n + 10), bounded 0.67–2.5) multiplies every fair value. First measurement: your
15 runed sales went for 1.96× the model, so fair values are raised ×1.50. A survival fit over all your listings
(sold and unsold, with time listed) also estimates the price sensitivity k; it is used only once it is well determined
(for now k stays 2.5). Fair is capped at the item's highest current ask and at 3× its real-sale evidence.

## The RCI Sync bookmark is a loader

The bookmark only opens the dashboard; the dashboard sends the current `sync.js` back to the game tab, which runs it.
So server updates reach the game without re-dragging the bookmark. (Bookmarks dragged before 2026-11-27 17:00 carry a
frozen copy of old code: delete and drag again once.) A newer run takes over from an older one still watching.

## Status island in the game tab
The sync box in the game tab has a **Minimizar** button. Minimized, it shrinks to a small black circle at the top
of the screen (it remembers this between runs):
- **green ring**: everything is fine; the ring fills up and the number counts down to the next watch cycle;
- **gold spinning arc**: working (sync, rune study, or a repricing/buy command);
- **blue flash**: something happened (sales found, a command finished); the message slides out for a few seconds;
- **red, pulsing, "!"**: an error; it stays red until you click the circle to open the panel.

## Tabs

**Painel** (summary + sales history) · **Vender** (your listings: tick rows, edit "Novo preço", then reprice or pull
them in one batch, one confirmation for the batch) · **Comprar** (trading lab) · **Mercado** · **Análise** (Slots e
runas, Simulador e oportunidades, Análise IA) · **Config**.

## Trading lab (Comprar)

A capped experiment to learn the real buy-and-resell mechanics: budget 1,000,000 zeny, at most 5 open positions,
at most 250,000 per item (all editable; enforced by the server). Only single pieces (quantity 1). Candidates (re-checked live in the game before being shown): runed
listings under fair value, item sell-through ≥ 30%, margin after fee ≥ 25%, listed at most 24 h ago (a "bargain" that
sat for days is rarely one). Resale target = the lower of the model's fair value and the item's real 7-day average
sale. Each purchase is confirmed; the executor re-checks the listing and its price right before buying (aborts if it
changed), buys (`POST rmt/listagens/{id}/comprar` `{personagemDestinoId, precoEsperadoMinor, quantidade: 1}`; the
game answers 409 `preco-mudou` if the price differs), collects the "Compra no Marketplace" mail, and lists at the target. Positions close automatically with the
real net value when the relisted item sells.

## Repricing queue (Vender)

"+ fila" puts a listing in the queue with the suggested price (editable), as **reprecificar** (cancel → collect the
item from the "Anúncio cancelado" mail → list again) or **retirar** (cancel only). Nothing runs until you click
**executar** on that row and confirm. **simular** only reads (your listings, inventory, mailbox) and shows the exact
requests it would send. Commands run inside the game tab, so the dashboard must be the tab opened by RCI Sync.
Game rules respected: listings are locked for 1 hour after creation; a full mailbox or no character online stops
it; the game's minimum price is checked. A listing that already sold is detected and skipped.
The market's view of your inventory lags the game after collecting mail (it updates when the game saves your
character). The row then waits ("aguardando item") and retries the listing every 90 s for 15 min. Listing any item
in the game (even a cheap one) forces the market to re-read your inventory right away, and the executor does that
by itself: if the item is still invisible ~20 s after collecting, it lists 1 unit from your largest consumable/material
stack at 9,999,999 ("atualizar inventário"), at most once per row. That listing appears in the queue as a **limpeza**
row: after the game's 1-hour lock the dashboard cancels it and collects the unit back from the mail automatically.
Requests (recorded from the game's own buttons): `POST rmt/listagens/{id}/cancelar` `{personagemDestinoId}` and
`POST rmt/listagens` `{personagemId, origem, posicao, identidade, quantidade, precoMinor, moeda}`, each with an
`Idempotency-Key` header. Collecting the mail goes through the game connection, so the executor clicks the game's own
"Coletar itens" button, after waiting for the attachment to load (~0.6 s after the mail opens).

## AI strategy brief (Análise IA tab)

The dashboard condenses its data into a JSON digest (~40 KB): your active listings with fair value, competition and
suggested price, your sales, every slot's sell-through and top runes, detected sales and resale opportunities.
The local server pipes it to the **Claude Code CLI** installed on this PC (`claude -p`, no API key), with every tool
disabled, so Claude only reads the digest and writes text. It returns a Markdown brief: actions for today, slot/rune
strategy, opportunities, and what in the data is uncertain. Briefs are saved in `data/briefs/`.
"ver dados" shows exactly what gets sent. Requires `claude` to be logged in (run `claude`, then `/login`, once).

## Files

- `server.mjs`: local server (127.0.0.1 only) and JSON storage
- `sync.js`: the script the bookmark runs in the game tab
- `model.mjs`: price-per-rune regression and fair value; `runes.mjs`: studies, vanished listings, calibration
- `public/`: the dashboard
- `data/`: everything collected (back it up with "Baixar backup" in Sync & config)
