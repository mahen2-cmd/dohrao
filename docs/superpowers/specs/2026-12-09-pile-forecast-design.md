# Pile forecast (admin only) — design

**Date:** 2026-12-09 · **Size:** small change · **Status:** approved

## Why

The admin wants to know how big their Studying pile will get at their current rate, using only the data since 17 November 2026, from a simple regression, with good graphics.

## Goals, non-goals

- A "Pile forecast" panel on the Statistics page, shown only to accounts with the admin role.
- Ordinary least squares on the daily pile size (rebuilt as in the Studying pile chart, `js/pile.js`) from 17 Nov 2026 to today.
- Not included: other users, server-side fitting, any model other than a straight line.

## Approaches considered

- **Linear regression in the browser (picked).** The pile history is already rebuilt there. On the real data: 23 days, slope 20.5 cards a day, R² 0.95.
- A curved or log fit: more than "simple regression", and less trustworthy on about 3 weeks of data.
- Fitting on the server: needs no data the browser lacks.

## Behaviour

- **The fit.** Points are the pile size at the end of each day, from 17 Nov 2026 through today (today counts as of now). x is the day index. The panel gives the slope, the intercept, R², and the residual standard error.
- **The forecast.** The fitted line continues from tomorrow to the end of the chosen period: 30, 91 or 360 days, following the page's switch. A 95% prediction interval is drawn around it: ŷ ± t(0.975, n−2) · s · √(1 + 1/n + (x−x̄)²/Sxx).
- **Capping.** The forecast never goes above the cards available, which is the pile now plus the reserve, nor below the pile now. When the line reaches the cap within the period, the panel says on what date the reserve would run out.
- **The chart.** An SVG line chart: actual points as a solid line with dots; the fit as a thin line over the history, continuing as a dashed line into the forecast; a shaded band; a "Today" marker. Hovering shows the date with the actual value or the forecast and its range. A screen-reader table lists the numbers.
- **The summary line.** "Growing by about 20.5 cards a day (R² 0.95). Forecast: about N cards by <date>, likely between L and H."
- **Too little data.** With fewer than 7 days since 17 Nov, or a flat series, the panel explains that instead of drawing a forecast.
- It follows the deck choice (all decks or one).

## Left to the builder

Colours and typography follow DESIGN.md and the dataviz skill. The t quantile can come from a small lookup or an approximation, since n is small.
