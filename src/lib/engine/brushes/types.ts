import type { StabilizerSettings } from "../stabilizer";

export type BrushCategory = "pen" | "pencil" | "paint" | "tools" | "eraser";

export type TipKind = "round" | "flat" | "bristle" | "chalk" | "splatter";

export type PressureCurve = "linear" | "easeIn" | "easeOut" | "easeInOut";

export type RotateMode = "fixed" | "follow" | "random";

export type GrainMovement = "fixed" | "moving";

export type GrainVariant = "fine" | "paper" | "rough";

export type BrushBlend = "normal" | "erase" | "multiply" | "smudge" | "blur";

export interface BrushTip {
  kind: TipKind;
  hardness: number;
  /** Width-to-height ratio, 0..1. */
  roundness: number;
  /** Tip angle in degrees. */
  angle: number;
  /** Stable seed for procedural tip shapes. */
  seed: number;
}

export interface BrushSizeRange {
  min: number;
  max: number;
  default: number;
}

export interface BrushOpacity {
  default: number;
}

export interface PressureMapping {
  curve: PressureCurve;
  /** Value at zero pressure, as a fraction of the full amount. */
  min: number;
}

export interface BrushDynamics {
  pressureToSize: PressureMapping;
  pressureToOpacity: PressureMapping;
  /** 0 = off. */
  tiltToSize: number;
  sizeJitter: number;
  opacityJitter: number;
  angleJitter: number;
  /** Scatter radius as a fraction of stamp size. */
  scatter: number;
  rotateMode: RotateMode;
}

export interface BrushGrain {
  enabled: boolean;
  variant: GrainVariant;
  scale: number;
  intensity: number;
  movement: GrainMovement;
}

export interface BrushPreset {
  id: string;
  name: string;
  category: BrushCategory;
  tip: BrushTip;
  /** Distance between stamps as a fraction of size. */
  spacing: number;
  size: BrushSizeRange;
  opacity: BrushOpacity;
  flow: number;
  dynamics: BrushDynamics;
  grain: BrushGrain | null;
  /** 0..1. Used by smudge and blur. */
  strength: number;
  stabilization: StabilizerSettings;
  blend: BrushBlend;
}
