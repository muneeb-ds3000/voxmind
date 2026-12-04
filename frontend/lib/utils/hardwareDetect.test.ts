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

  it('classifies high-end NVIDIA/AMD GPUs and Apple Pro/Max chips as Tier A', () => {
    const rtx = classifyHardwareClient(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      16,
    );
    expect(rtx.tier).toBe('A');
    expect(rtx.gpuLabel).toBe('NVIDIA GeForce RTX 5060 Ti');
    expect(rtx.source).toBe('webgl');

    const amd = classifyHardwareClient(
      'ANGLE (AMD, AMD Radeon RX 7800 XT Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      12,
    );
    expect(amd.tier).toBe('A');

    const appleMax = classifyHardwareClient(
      'ANGLE (Apple, Apple M3 Max, OpenGL 4.1)',
      16,
      14,
    );
    expect(appleMax.tier).toBe('A');
  });

  it('classifies mid-range GPUs as Tier B and entry 4 GB GPUs as Tier C', () => {
    const rtx4060 = classifyHardwareClient(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      12,
    );
    expect(rtx4060.tier).toBe('B');

    const rtx3050 = classifyHardwareClient(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      12,
    );
    expect(rtx3050.tier).toBe('C');

    const appleBase = classifyHardwareClient('Apple M2', 8, 8);
    expect(appleBase.tier).toBe('B');
  });

  it('classifies 8 GB quad-core integrated Intel graphics as Tier C and weak/low-RAM as Tier D', () => {
    const intel = classifyHardwareClient(
      'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      8,
    );
    expect(intel.tier).toBe('C');

    const swiftLowCore = classifyHardwareClient(
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      4,
      2,
    );
    expect(swiftLowCore.tier).toBe('D');
  });

  it('uses Electron host RAM + GPU together so 16 GB CPU laptops do not recommend Tier A', () => {
    const laptop16Igpu = classifyHardwareClient(
      'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      8,
      15.8,
    );
    expect(laptop16Igpu.tier).toBe('B');
    expect(laptop16Igpu.source).toBe('desktop');
    expect(laptop16Igpu.ramGb).toBe(15.8);
    expect(laptop16Igpu.summary).toBe('CPU Mode · 16 GB RAM');

    const laptop8Igpu = classifyHardwareClient(
      'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      8,
      7.9,
    );
    expect(laptop8Igpu.tier).toBe('C');
    expect(laptop8Igpu.source).toBe('desktop');

    const laptop4 = classifyHardwareClient(null, 4, 4, 4);
    expect(laptop4.tier).toBe('D');
    expect(laptop4.source).toBe('desktop');

    const rtxDesktop = classifyHardwareClient(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)',
      8,
      16,
      32,
    );
    expect(rtxDesktop.tier).toBe('A');
    expect(rtxDesktop.summary).toBe('NVIDIA GeForce RTX 5060 Ti · 32 GB RAM');

    const apple16 = classifyHardwareClient('ANGLE (Apple, Apple M3 Pro, OpenGL 4.1)', 8, 12, 16);
    expect(apple16.tier).toBe('B');

    const apple24 = classifyHardwareClient('ANGLE (Apple, Apple M3 Pro, OpenGL 4.1)', 8, 12, 24);
    expect(apple24.tier).toBe('A');
  });
});
