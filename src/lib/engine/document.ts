export interface Layer {
  readonly id: number;
  name: string;
  readonly canvas: OffscreenCanvas;
  visible: boolean;
}

export class Document {
  readonly width: number;
  readonly height: number;
  readonly layers: Layer[] = [];
  readonly strokeCanvas: OffscreenCanvas;
  readonly grainedStrokeCanvas: OffscreenCanvas;
  activeLayer: Layer;
  strokeActive = false;
  strokeGrained = false;
  strokeOpacity = 1;
  strokeErases = false;

  constructor(width = 2048, height = 2048) {
    this.width = width;
    this.height = height;

    const background = createLayer(0, "Background", width, height, "#ffffff");
    const layer1 = createLayer(1, "Layer 1", width, height, null);

    this.layers.push(background, layer1);
    this.activeLayer = layer1;
    this.strokeCanvas = new OffscreenCanvas(width, height);
    this.grainedStrokeCanvas = new OffscreenCanvas(width, height);
  }
}

function createLayer(
  id: number,
  name: string,
  width: number,
  height: number,
  fill: string | null,
): Layer {
  const canvas = new OffscreenCanvas(width, height);

  if (fill !== null) {
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = fill;
      context.fillRect(0, 0, width, height);
    }
  }

  return { id, name, canvas, visible: true };
}
