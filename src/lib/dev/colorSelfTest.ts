import { hsvToRgb, parseHex, rgbToHsv } from "$lib/engine/color";
import { mulberry32 } from "$lib/engine/brushes/random";
import { ColorState } from "$lib/state/color.svelte";

const PREFIX = "[color self-test]";
const ROUND_TRIP_COUNT = 1000;
const ROUND_TRIP_SEED = 0x1a1a1a;

interface SelfTestResult {
  passed: number;
  failed: number;
}

/**
 * Dev-only check for the HSV/RGB color model: conversion round-trips, hue and
 * saturation retention when picking achromatic colors, and hex parsing edges.
 */
export function runColorSelfTest(): SelfTestResult {
  let passed = 0;
  let failed = 0;

  function report(ok: boolean, label: string): void {
    if (ok) {
      passed++;
      console.log(`${PREFIX} PASS ${label}`);
    } else {
      failed++;
      console.error(`${PREFIX} FAIL ${label}`);
    }
  }

  console.log(`${PREFIX} starting`);

  checkRoundTrip(report);
  checkHueRetention(report);
  checkParseHex(report);

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

function checkRoundTrip(report: (ok: boolean, label: string) => void): void {
  const random = mulberry32(ROUND_TRIP_SEED);
  let maxError = 0;

  for (let index = 0; index < ROUND_TRIP_COUNT; index++) {
    const red = Math.floor(random() * 256);
    const green = Math.floor(random() * 256);
    const blue = Math.floor(random() * 256);

    const hsv = rgbToHsv(red, green, blue);
    const rgb = hsvToRgb(hsv.h, hsv.s, hsv.v);

    maxError = Math.max(
      maxError,
      Math.abs(rgb.r - red),
      Math.abs(rgb.g - green),
      Math.abs(rgb.b - blue),
    );
  }

  report(
    maxError <= 1,
    `rgb -> hsv -> rgb round-trip (${ROUND_TRIP_COUNT} colors, max error ${maxError})`,
  );
}

function checkHueRetention(
  report: (ok: boolean, label: string) => void,
): void {
  const state = new ColorState();

  report(state.setHex("#3a7bd5"), "setHex accepts #3a7bd5");
  const hue = state.h;
  const saturation = state.s;

  state.setHex("#000000");
  report(state.v === 0, "black sets value to 0");
  report(state.h === hue, "black keeps the previous hue");
  report(state.s === saturation, "black keeps the previous saturation");

  state.setHex("#ffffff");
  report(state.h === hue, "white after black keeps the previous hue");
  report(state.s === 0, "white sets saturation to 0");
}

function checkParseHex(report: (ok: boolean, label: string) => void): void {
  const shorthand = parseHex("#fff");
  report(
    shorthand !== null &&
      shorthand.r === 255 &&
      shorthand.g === 255 &&
      shorthand.b === 255,
    "#fff expands to white",
  );

  const sixDigit = parseHex("ABCDEF");
  report(
    sixDigit !== null &&
      sixDigit.r === 0xab &&
      sixDigit.g === 0xcd &&
      sixDigit.b === 0xef,
    "ABCDEF without # parses",
  );

  report(parseHex("#12") === null, "#12 is rejected");
  report(parseHex("zzzzzz") === null, "zzzzzz is rejected");
}
