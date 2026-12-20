import type { ImageAsset } from "nsh";
import type { BloubPlushShapeId } from "./bloubData";
import circle from "./plush/circle.png";
import cloud from "./plush/cloud.png";
import droplet from "./plush/droplet.png";
import ghost from "./plush/ghost.png";
import hexagon from "./plush/hexagon.png";
import jellyfish from "./plush/jellyfish.png";
import octopus from "./plush/octopus.png";
import pebble from "./plush/pebble.png";
import squircle from "./plush/squircle.png";
import triangle from "./plush/triangle.png";

/** Original 256×256 grayscale+alpha studio plush base textures, tinted at runtime to any colour. */
export const PLUSH_ASSETS: Record<BloubPlushShapeId, ImageAsset> = {
  ghost,
  circle,
  cloud,
  squircle,
  pebble,
  triangle,
  hexagon,
  droplet,
  jellyfish,
  octopus,
};
