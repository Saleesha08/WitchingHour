import { describe, expect, it } from 'vitest';
import { fitScale } from './fitToScreen';

describe('fitScale', () => {
  it('leaves screens the desktop layout fits as they are', () => {
    expect(fitScale(1920, 1080)).toBe(1);
    expect(fitScale(1200, 660)).toBe(1);
  });

  it('scales smaller landscape screens down to a 1200 × 660 layout', () => {
    expect(fitScale(800, 450)).toBeCloseTo(0.6667, 4); // a lobby iframe
    expect(fitScale(1024, 576)).toBeCloseTo(0.8533, 4);
    expect(fitScale(1366, 600)).toBeCloseTo(0.9091, 4); // wide but short
    expect(fitScale(844, 390)).toBeCloseTo(0.5909, 4); // a phone on its side
  });

  it('scales portrait tablets by their width', () => {
    expect(fitScale(768, 1024)).toBe(0.64);
  });

  it('keeps the mobile layout for phones held upright', () => {
    expect(fitScale(390, 844)).toBe(1);
    expect(fitScale(760, 1000)).toBe(1);
  });
});
