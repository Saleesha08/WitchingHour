const base = import.meta.env.BASE_URL;

/**
 * The only place that knows about art files. To swap the witch, replace the files in public/assets,
 * then adjust aspect/anchor/tail/pitchDeg below to fit the new artwork.
 *
 * Files are sized for download, not editing (about 2 MB for a first visit): the witch videos are
 * 448 × 448 VP9 (crf 42, about 1.8 × her size on screen), the bat 256 × 256, pictures WebP at about
 * twice the size they are shown, and the music 128 kbps, fetched only once sound is on. The full-size originals are in
 * art-originals/, which isn't deployed. A changed file gets a new name, so browsers never keep an old copy.
 */
export const ASSETS = {
  logo: `${base}assets/witchinghour_logo_448.webp`,
  /** Wider than the scene: it starts on its left edge and pans right once the witch reaches the end of her path. */
  background: {
    file: `${base}assets/long_background_q78.webp`,
    /** width / height of the image. */
    aspect: 2048 / 768,
    /**
     * Where she waits on the wall before take-off: the point of her that rides the flight path (witch.anchor),
     * as fractions of the image's width and height. Change this if the picture changes.
     */
    seat: { x: 0.1685, y: 0.5774 },
    /** Her width as a fraction of the image's height, so she sits on the wall the same way on any screen. */
    witchWidth: 0.3128,
  },
  /** A transparent loop of one bat flapping in place, facing left. Bats cross the sky as decoration. */
  bat: `${base}assets/bat_flying_loop_256.webm`,
  /** Played as she falls after a crash. */
  scream: `${base}assets/scream.mp3`,
  music: {
    file: `${base}assets/spellcraft_128k.mp3`,
    /** The file has silence at both ends, which would sound like the music had stopped. */
    loopStartS: 0.1,
    loopEndS: 112.9,
  },
  witch: {
    video: `${base}assets/witch_flying_loop_448.webm`,
    /** Played once near the end of betting, then the loop takes over at endS. The file is cut just after endS. */
    jump: {
      video: `${base}assets/witch_jump_then_fly_448.webm`,
      endS: 4.03,
      /** When the broom catches fire, in seconds. */
      flameS: 2.2,
      /** Maps the squashed jump frames onto the loop's proportions, as fractions of the canvas. */
      stretch: { scaleX: 1.005, offsetX: 0.01, scaleY: 1.335, offsetY: -0.06 },
      /** Spare canvas above and below the artwork, because the stretched frames overflow it. */
      padding: { top: 0.02, bottom: 0.1 },
    },
    /** Loops while she falls after a crash. She flails in place, so the scene supplies the drop. */
    fallVideo: `${base}assets/witch_falling_loop_448.webm`,
    /** One transparent frame of the video, for browsers that cannot play transparent WebM. */
    still: `${base}assets/witch_still_448.webp`,
    /** width / height of the artwork. */
    aspect: 1,
    fps: 24,
    /** Point of the artwork that rides the trajectory, as fractions of width and height. */
    anchor: { x: 0.55, y: 0.6 },
    /** Where trail particles leave the broom, as fractions of width and height. */
    tail: { x: 0.12, y: 0.76 },
    /** How far the artwork already climbs. Rotation only adds to this once the path is steeper. */
    pitchDeg: -26,
  },
} as const;
