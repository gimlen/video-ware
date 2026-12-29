export interface LocalTtsVoicePreset {
  id: string;
  name: string;
  language: string;
  description: string;
}

// Video Ware-owned voice directions for VoxCPM2. These are original
// prompt presets, not profiles or assets copied from AutoActor.
export const LOCAL_TTS_VOICE_PRESETS: readonly LocalTtsVoicePreset[] = [
  {
    id: 'clear-narrator',
    name: 'Clear narrator',
    language: 'Multilingual',
    description: 'A clear, steady, natural narrator with precise articulation and an even, measured pace.',
  },
  {
    id: 'warm-conversational',
    name: 'Warm conversational',
    language: 'Multilingual',
    description: 'A warm, relaxed conversational voice with natural phrasing, gentle expression and clear diction.',
  },
  {
    id: 'documentary',
    name: 'Documentary',
    language: 'Multilingual',
    description: 'A composed documentary narrator with confident delivery, controlled emphasis and a deliberate pace.',
  },
  {
    id: 'energetic-explainer',
    name: 'Energetic explainer',
    language: 'Multilingual',
    description: 'An engaging, upbeat explanatory voice with lively but controlled energy and crisp articulation.',
  },
] as const satisfies readonly LocalTtsVoicePreset[];

export function findLocalTtsVoicePreset(
  id: string
): LocalTtsVoicePreset | undefined {
  return LOCAL_TTS_VOICE_PRESETS.find((preset) => preset.id === id);
}