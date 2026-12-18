/**
 * About panel: native <dialog> (keyboard-closable, focus-trapping for free)
 * showing attribution.json strings, a methodology summary and the two
 * mandatory labels. Attribution fetch failure degrades to a note.
 */

import { z } from 'zod';
import {
  BOUNDARY_SOURCE_LABEL,
  CLASSIFICATION_SOURCE_LABEL,
  HEIGHT_SOURCE_LABEL,
} from '../layers/aoi';
import { AttributionSchema } from '../layers/stats';

export interface AboutPanelOptions {
  /** attribution.json URL; fetched lazily on first open. */
  attributionUrl?: string;
}

const DEFAULT_ATTRIBUTION_URL = `${import.meta.env?.BASE_URL ?? '/'}data/wagga-2021/attribution.json`;

export interface AboutPanelHandle {
  root: HTMLDialogElement;
  open(): void;
  close(): void;
  /** Pre-fetches attribution.json (optional; open() fetches on demand). */
  preload(): Promise<void>;
  dispose(): void;
}

const METHODOLOGY_SUMMARY =
  'Classification combines ESA WorldCover v200 2021 land cover with ESA ' +
  'WorldCereal 2021 MODELSv100 temporary-crop products (winter cereals, ' +
  'maize, other temporary crops) at 10 m over a 25 × 25 km AOI around Wagga ' +
  'Wagga, NSW (EPSG:7855 / GDA2020 MGA zone 55). Display classes are the ' +
  'harmonised ids stored in the thematic R byte; WorldCereal confidence is ' +
  'kept in G; WorldCover ids in B; the raw temporary-crop detection flag in ' +
  'A bit0. Terrain is a 5 m bare-earth DTM (Geoscience Australia LiDAR + ' +
  'NSW 5 m elevation fill). ' +
  'Crop heights are fixed visual presets per class — they are not field ' +
  'measurements.';

export function mountAboutPanel(
  container: HTMLElement,
  options: AboutPanelOptions = {},
): AboutPanelHandle {
  const attributionUrl = options.attributionUrl ?? DEFAULT_ATTRIBUTION_URL;
  let loaded = false;

  const root = document.createElement('dialog');
  root.className = 'wc-about';
  root.setAttribute('aria-label', 'About this viewer');

  const header = document.createElement('div');
  header.className = 'wc-about__header';
  const title = document.createElement('h2');
  title.className = 'wc-about__title';
  title.textContent = 'Wagga Wagga Crop 3D — about & attribution';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'wc-btn';
  close.textContent = 'Close';
  close.addEventListener('click', () => root.close());
  header.append(title, close);

  const body = document.createElement('div');
  body.className = 'wc-about__body';

  const section = (heading: string): HTMLDivElement => {
    const h = document.createElement('h3');
    h.textContent = heading;
    body.appendChild(h);
    return body;
  };
  const list = (): HTMLUListElement => {
    const ul = document.createElement('ul');
    body.appendChild(ul);
    return ul;
  };

  const paragraph = (text: string): HTMLParagraphElement => {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
  };

  section('Methodology summary');
  body.appendChild(paragraph(METHODOLOGY_SUMMARY));

  section('Data sources & provenance');
  body.appendChild(paragraph(CLASSIFICATION_SOURCE_LABEL));
  const attributionList = list();

  section('Mandatory labels');
  const labels = document.createElement('div');
  labels.className = 'wc-about__labels wc-disclaimer';
  labels.textContent = HEIGHT_SOURCE_LABEL;
  const labels2 = document.createElement('div');
  labels2.className = 'wc-about__labels wc-disclaimer';
  labels2.textContent = BOUNDARY_SOURCE_LABEL;
  body.append(labels, labels2);

  root.append(header, body);
  container.appendChild(root);

  const fillAttribution = (data: z.infer<typeof AttributionSchema> | null): void => {
    attributionList.replaceChildren();
    const groups: Array<readonly [string, readonly string[] | undefined]> = [
      ['Terrain', data?.terrain],
      ['Sentinel-2', data?.sentinel2],
      ['Land cover', data?.landcover],
      ['Cropland', data?.cropland],
      ['Embedding', data?.embedding],
    ];
    for (const [label, items] of groups) {
      for (const item of items ?? []) {
        const li = document.createElement('li');
        li.textContent = `${label}: ${item}`;
        attributionList.appendChild(li);
      }
    }
    if (data?.note) {
      const li = document.createElement('li');
      li.textContent = data.note;
      attributionList.appendChild(li);
    }
    if (attributionList.children.length === 0) {
      const li = document.createElement('li');
      li.textContent = 'Attribution data unavailable (attribution.json not loaded).';
      attributionList.appendChild(li);
    }
  };

  const preload = async (): Promise<void> => {
    if (loaded) {
      return;
    }
    loaded = true;
    try {
      const response = await fetch(attributionUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const parsed = AttributionSchema.safeParse(await response.json());
      fillAttribution(parsed.success ? parsed.data : null);
    } catch {
      fillAttribution(null);
    }
  };

  return {
    root,
    open: () => {
      void preload();
      if (!root.open) {
        root.showModal();
      }
    },
    close: () => root.close(),
    preload,
    dispose: () => root.remove(),
  };
}
