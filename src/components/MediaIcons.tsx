/** Shared media control glyphs (CSS-drawn). */

export function PlayPauseIcon({ playing }: { playing: boolean }) {
  return playing ? (
    <span className="media-icon media-icon--pause" aria-hidden />
  ) : (
    <span className="media-icon media-icon--play" aria-hidden />
  );
}

export function StopIcon() {
  return <span className="media-icon media-icon--stop" aria-hidden />;
}

/** Outward corner arrows — reads as expand, not stop. */
export function MaximizeIcon() {
  return <span className="media-icon media-icon--expand" aria-hidden />;
}

export function MinimizeIcon() {
  return <span className="media-icon media-icon--minimize" aria-hidden />;
}
