import { describe, expect, it } from 'vitest';

import {
  classifyHardwareClient,
  cleanWebGLRenderer,
} from './hardwareDetect';

describe('hardwareDetect', () => {
  it('strips ANGLE, Direct3D, and PCI hex suffixes cleanly', () => {
    expect(
      cleanWebGLRenderer(
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Ti (0x00002D04) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      ),
    ).toBe('NVIDIA GeForce RTX 5060 Ti');

    expect(
      cleanWebGLRenderer('ANGLE (Apple, Apple M3 Pro, OpenGL 4.1)'),
    ).toBe('Apple M3 Pro');

    expect(
      cleanWebGLRenderer(
        'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E92) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      ),
    ).toBe('Intel UHD Graphics 630');
  });

  it('classifies high-end GPUs and Apple Pro/Max chips as Tier A', () => {
    const rtx = classifyHardwareClient(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      16,
    );
    expect(rtx.tier).toBe('A');
    expect(rtx.gpuLabel).toBe('NVIDIA GeForce RTX 5060 Ti');
    expect(rtx.source).toBe('webgl');

    const appleMax = classifyHardwareClient(
      'ANGLE (Apple, Apple M3 Max, OpenGL 4.1)',
      16,
      14,
    );
    expect(appleMax.tier).toBe('A');
  });

  it('classifies mid-range GPUs and base Apple Silicon as Tier B', () => {
    const rtx3050 = classifyHardwareClient(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      12,
    );
    expect(rtx3050.tier).toBe('B');

    const appleBase = classifyHardwareClient('Apple M2', 8, 8);
    expect(appleBase.tier).toBe('B');
  });

  it('classifies integrated Intel graphics and SwiftShader as Tier C', () => {
    const intel = classifyHardwareClient(
      'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      8,
    );
    expect(intel.tier).toBe('C');

    const swift = classifyHardwareClient(
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      8,
      4,
    );
    expect(swift.tier).toBe('C');
  });
});
