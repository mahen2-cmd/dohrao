// The small map on each tile of the Knowledge graphs page, as shapes to draw.

/** How many colours the lanes take turns in (`--graph-0` and on, in styles.css). */
export const GRAPH_COLORS = 8;

/** The colour a lane has, on the map and beside its skills in the search. */
export const laneColor = (lane) => `var(--graph-${Math.max(0, lane) % GRAPH_COLORS})`;

/**
 * The map's bars, in a box `width` by `height`: each lane is a row, and each depth in it a bar as
 * tall as its share of skills, so a graph shows where it is broad and how far it runs.
 */
export function mapBars(lanes, width, height) {
  const columns = Math.max(1, ...lanes.map((lane) => lane.levels.length));
  const most = Math.max(1, ...lanes.flatMap((lane) => lane.levels));
  const row = height / Math.max(1, lanes.length);
  const step = width / columns;
  const round = (n) => Math.round(n * 100) / 100;
  return lanes.flatMap((lane, i) =>
    lane.levels.flatMap((count, depth) => {
      if (!count) return [];
      // By square root, so a few skills still show beside the broadest level.
      const tall = Math.max(2, Math.sqrt(count / most) * row * 0.86);
      return [{ x: round(depth * step), y: round(i * row + (row - tall) / 2), width: round(step * 0.78), height: round(tall), color: laneColor(i) }];
    }),
  );
}
