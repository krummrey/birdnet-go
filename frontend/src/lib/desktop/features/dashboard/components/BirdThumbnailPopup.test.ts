import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent } from '@testing-library/svelte';
import { renderTyped, screen } from '../../../../../test/render-helpers';
import BirdThumbnailPopup from './BirdThumbnailPopup.svelte';

const PROPS = {
  thumbnailUrl: '/api/v2/media/species-image?name=Turdus%20merula',
  commonName: 'Common Blackbird',
  scientificName: 'Turdus merula',
  detectionUrl: '/ui/detections?queryType=species',
};

/** Renders the component, opens the popup and returns its enlarged image. */
async function openPopup(): Promise<HTMLImageElement> {
  renderTyped(BirdThumbnailPopup, { props: PROPS });
  await fireEvent.mouseEnter(screen.getByRole('link'));

  const popup = await screen.findByRole('tooltip');
  const image = popup.querySelector('img');
  if (!image) throw new Error('popup image not found');
  return image;
}

/** Sets natural dimensions on an image element. */
function setNaturalSize(image: HTMLImageElement, width: number, height: number) {
  Object.defineProperty(image, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(image, 'naturalHeight', { value: height, configurable: true });
}

/** Returns the numeric aspect-ratio (width / height) set on an element. */
function aspectRatioOf(element: HTMLElement | null | undefined): number {
  const raw = element?.style.getPropertyValue('aspect-ratio') ?? '';
  const [width, height] = raw.split('/').map(part => Number(part.trim()));
  return width / height;
}

/** Reports natural dimensions the way a real loaded image would. */
async function reportNaturalSize(image: HTMLImageElement, width: number, height: number) {
  setNaturalSize(image, width, height);
  await fireEvent.load(image);
}

describe('BirdThumbnailPopup image container', () => {
  afterEach(() => {
    cleanup();
  });

  it('keeps the 4:3 placeholder box while the image loads', async () => {
    const image = await openPopup();

    expect(aspectRatioOf(image.parentElement)).toBeCloseTo(4 / 3);
  });

  it('takes the landscape image aspect ratio once the image has loaded', async () => {
    const image = await openPopup();

    await reportNaturalSize(image, 800, 400);

    expect(aspectRatioOf(image.parentElement)).toBeCloseTo(2);
  });

  it('takes a square image aspect ratio once the image has loaded', async () => {
    const image = await openPopup();

    await reportNaturalSize(image, 500, 500);

    expect(aspectRatioOf(image.parentElement)).toBeCloseTo(1);
  });

  it('takes a portrait image aspect ratio once the image has loaded', async () => {
    const image = await openPopup();

    await reportNaturalSize(image, 400, 600);

    expect(aspectRatioOf(image.parentElement)).toBeCloseTo(400 / 600);
  });

  it('uses the already loaded thumbnail ratio when the popup opens', async () => {
    renderTyped(BirdThumbnailPopup, { props: PROPS });
    // The row thumbnail loads the same image URL, so its natural size is known
    // before the popup image gets a chance to load.
    setNaturalSize(screen.getByAltText(PROPS.commonName), 300, 600);

    await fireEvent.mouseEnter(screen.getByRole('link'));

    const popup = await screen.findByRole('tooltip');
    const image = popup.querySelector('img');
    if (!image) throw new Error('popup image not found');
    expect(aspectRatioOf(image.parentElement)).toBeCloseTo(300 / 600);
  });

  it('caps the image height so tall images still fit the viewport', async () => {
    const image = await openPopup();

    expect(image.parentElement?.style.getPropertyValue('max-height')).toBe('calc(100vh - 12rem)');
  });
});
