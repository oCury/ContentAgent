/**
 * ScriptGeneratorService - Jest test suite (TDD)
 * Tests verify: retention hooks, JSON output structure, and VideoProject status update.
 */

import { PrismaClient } from '@prisma/client';
import { VideoProjectStatus } from '@prisma/client';
import { ScriptGeneratorService, ScriptOutput } from './ScriptGeneratorService';

// Mock for Gemini 3.1 Pro API (injected into service constructor)
const mockGenerateContent = jest.fn();

// Retention hook patterns (common YouTube Shorts engagement techniques)
const RETENTION_HOOK_PATTERNS = [
  /wait\s+(until|for|before)/i,
  /you\s+won'?t\s+believe/i,
  /in\s+\d+\s+second/i,
  /before\s+you\s+(leave|skip|go)/i,
  /don'?t\s+skip/i,
  /this\s+changes?\s+everything/i,
  /what\s+happens?\s+next/i,
  /the\s+secret\s+(to|is|behind)/i,
  /here'?s\s+(why|what|how)/i,
  /\?\s*$/m, // Rhetorical question
];

function countRetentionHooks(script: string): number {
  let count = 0;
  for (const pattern of RETENTION_HOOK_PATTERNS) {
    const matches = script.match(new RegExp(pattern.source, 'gi'));
    if (matches) count += matches.length;
  }
  return count;
}

describe('ScriptGeneratorService', () => {
  let service: ScriptGeneratorService;
  let mockPrisma: jest.Mocked<PrismaClient>;

  const mockVideoProject = {
    id: 'vp-123',
    title: 'Test Video',
    script: null,
    status: VideoProjectStatus.MINED,
    compliancePassed: false,
    outputPath: null,
    nicheId: 'niche-1',
    trendSourceId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockScriptOutput: ScriptOutput = {
    narration:
      'Wait until you see this. You won\'t believe what happens next. In 3 seconds, everything changes. Before you leave, here\'s the secret to success.',
    visualPrompts: [
      'Close-up of surprised face',
      'Quick cut to product reveal',
      'Wide shot of transformation',
    ],
  };

  const mockGeminiJsonResponse = JSON.stringify(mockScriptOutput);

  beforeEach(() => {
    jest.clearAllMocks();

    mockPrisma = {
      videoProject: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    } as unknown as jest.Mocked<PrismaClient>;

    mockGenerateContent.mockResolvedValue({
      response: {
        text: () => mockGeminiJsonResponse,
      },
    });

    service = new ScriptGeneratorService(
      mockPrisma,
      { generateContent: mockGenerateContent }
    );
  });

  describe('retention hooks', () => {
    it('should generate a script containing at least 3 retention hooks', async () => {
      (mockPrisma.videoProject.findUnique as jest.Mock).mockResolvedValue(
        mockVideoProject
      );
      (mockPrisma.videoProject.update as jest.Mock).mockResolvedValue({
        ...mockVideoProject,
        script: mockScriptOutput.narration,
        status: VideoProjectStatus.SCRIPTED,
      });

      const result = await service.generateScript('vp-123');

      const hookCount = countRetentionHooks(result.narration);
      expect(hookCount).toBeGreaterThanOrEqual(3);
    });
  });

  describe('output structure', () => {
    it('should map output correctly to JSON object with narration and visual prompts', async () => {
      (mockPrisma.videoProject.findUnique as jest.Mock).mockResolvedValue(
        mockVideoProject
      );
      (mockPrisma.videoProject.update as jest.Mock).mockResolvedValue({
        ...mockVideoProject,
        script: mockScriptOutput.narration,
        status: VideoProjectStatus.SCRIPTED,
      });

      const result = await service.generateScript('vp-123');

      expect(result).toMatchObject({
        narration: expect.any(String),
        visualPrompts: expect.any(Array),
      });
      expect(result.narration).toBeTruthy();
      expect(Array.isArray(result.visualPrompts)).toBe(true);
      expect(result.visualPrompts.length).toBeGreaterThan(0);
      result.visualPrompts.forEach((prompt) => {
        expect(typeof prompt).toBe('string');
      });
    });

    it('should parse Gemini API response as valid JSON with required fields', async () => {
      (mockPrisma.videoProject.findUnique as jest.Mock).mockResolvedValue(
        mockVideoProject
      );
      (mockPrisma.videoProject.update as jest.Mock).mockResolvedValue({
        ...mockVideoProject,
        script: mockScriptOutput.narration,
        status: VideoProjectStatus.SCRIPTED,
      });

      const result = await service.generateScript('vp-123');

      expect(result).toHaveProperty('narration');
      expect(result).toHaveProperty('visualPrompts');
      expect(typeof result.narration).toBe('string');
      expect(Array.isArray(result.visualPrompts)).toBe(true);
    });
  });

  describe('VideoProject status update', () => {
    it('should update VideoProject status to SCRIPTED in the database', async () => {
      (mockPrisma.videoProject.findUnique as jest.Mock).mockResolvedValue(
        mockVideoProject
      );
      (mockPrisma.videoProject.update as jest.Mock).mockResolvedValue({
        ...mockVideoProject,
        script: mockScriptOutput.narration,
        status: VideoProjectStatus.SCRIPTED,
      });

      await service.generateScript('vp-123');

      expect(mockPrisma.videoProject.update).toHaveBeenCalledWith({
        where: { id: 'vp-123' },
        data: expect.objectContaining({
          status: VideoProjectStatus.SCRIPTED,
        }),
      });
    });

    it('should persist script content when updating to SCRIPTED', async () => {
      (mockPrisma.videoProject.findUnique as jest.Mock).mockResolvedValue(
        mockVideoProject
      );
      (mockPrisma.videoProject.update as jest.Mock).mockResolvedValue({
        ...mockVideoProject,
        script: mockScriptOutput.narration,
        status: VideoProjectStatus.SCRIPTED,
      });

      await service.generateScript('vp-123');

      expect(mockPrisma.videoProject.update).toHaveBeenCalledWith({
        where: { id: 'vp-123' },
        data: expect.objectContaining({
          status: VideoProjectStatus.SCRIPTED,
          script: expect.any(String),
        }),
      });
    });
  });

  describe('Gemini API integration', () => {
    it('should call Gemini API with appropriate prompt', async () => {
      (mockPrisma.videoProject.findUnique as jest.Mock).mockResolvedValue(
        mockVideoProject
      );
      (mockPrisma.videoProject.update as jest.Mock).mockResolvedValue({
        ...mockVideoProject,
        script: mockScriptOutput.narration,
        status: VideoProjectStatus.SCRIPTED,
      });

      await service.generateScript('vp-123');

      expect(mockGenerateContent).toHaveBeenCalled();
      const callArg = mockGenerateContent.mock.calls[0][0];
      expect(callArg).toBeDefined();
      expect(typeof callArg).toBe('string');
    });

    it('should use mocked Gemini response for script generation', async () => {
      const customResponse = {
        narration: 'Custom narration with hooks. Wait for it. You won\'t believe. In 5 seconds.',
        visualPrompts: ['Prompt 1', 'Prompt 2', 'Prompt 3'],
      };
      mockGenerateContent.mockResolvedValueOnce({
        response: { text: () => JSON.stringify(customResponse) },
      });

      (mockPrisma.videoProject.findUnique as jest.Mock).mockResolvedValue(
        mockVideoProject
      );
      (mockPrisma.videoProject.update as jest.Mock).mockResolvedValue({
        ...mockVideoProject,
        script: customResponse.narration,
        status: VideoProjectStatus.SCRIPTED,
      });

      const result = await service.generateScript('vp-123');

      expect(result.narration).toBe(customResponse.narration);
      expect(result.visualPrompts).toEqual(customResponse.visualPrompts);
    });
  });
});
