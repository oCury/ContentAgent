/**
 * ScriptGeneratorService - TDD stub (not implemented yet).
 * Generates retention-focused scripts for VideoProjects using Gemini 3.1 Pro.
 */

import { PrismaClient } from '@prisma/client';

export interface ScriptOutput {
  narration: string;
  visualPrompts: string[];
}

export class ScriptGeneratorService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly geminiModel: { generateContent: (prompt: string) => Promise<{ text: () => string }> }
  ) {}

  async generateScript(videoProjectId: string): Promise<ScriptOutput> {
    throw new Error('Not implemented');
  }
}
