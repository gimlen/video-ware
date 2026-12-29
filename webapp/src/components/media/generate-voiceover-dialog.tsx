'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Loader2, Mic2, WandSparkles } from 'lucide-react';
import { toast } from 'sonner';
import type { GenerateSpeechPayload } from '@project/shared';
import { TaskMutator } from '@project/shared/mutator';
import { useTaskDetails } from '@/hooks/use-task-details';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import pb from '@/lib/pocketbase-client';

interface VoiceProfileOption {
  id: string;
  name: string;
  language: string;
}

interface VoiceCatalogResponse {
  contract: 'video-ware.local-tts.v1';
  runtimeManagedByWorker: boolean;
  profiles: VoiceProfileOption[];
}

interface VoiceReferenceOption {
  id: string;
  name: string;
  durationSeconds: number;
}

interface VoiceReferencesResponse {
  contract: 'video-ware.local-tts.references.v1';
  workspaceId: string;
  references: VoiceReferenceOption[];
}

interface GenerateVoiceoverDialogProps {
  workspaceId: string;
  userId: string;
}

export function GenerateVoiceoverDialog({
  workspaceId,
  userId,
}: GenerateVoiceoverDialogProps) {
  const [open, setOpen] = useState(false);
  const [profiles, setProfiles] = useState<VoiceProfileOption[]>([]);
  const [profilesLoading, setProfilesLoading] = useState(false);
  const [references, setReferences] = useState<VoiceReferenceOption[]>([]);
  const [referencesLoading, setReferencesLoading] = useState(false);
  const [referenceMediaId, setReferenceMediaId] = useState('none');
  const [text, setText] = useState('');
  const [voiceProfileId, setVoiceProfileId] = useState('');
  const [seed, setSeed] = useState('42');
  const [instruction, setInstruction] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const taskMutator = useMemo(() => new TaskMutator(pb), []);
  const {
    task: activeTask,
    isLoading: activeTaskLoading,
    error: activeTaskError,
  } = useTaskDetails(activeTaskId ?? '');

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    const token = pb.authStore.token;
    if (!token) {
      toast.error('Your session has expired. Sign in again.');
      setOpen(false);
      return;
    }

    const headers = { Authorization: `Bearer ${token}` };
    const loadVoiceCatalog = async (): Promise<VoiceCatalogResponse> => {
      const response = await fetch('/api-next/local-tts/voices', {
        method: 'GET',
        cache: 'no-store',
        headers,
      });
      const body = (await response.json()) as
        | VoiceCatalogResponse
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          'error' in body && body.error
            ? body.error
            : `Voice catalog request failed (HTTP ${response.status}).`
        );
      }
      if (
        !('profiles' in body) ||
        body.contract !== 'video-ware.local-tts.v1' ||
        !Array.isArray(body.profiles)
      ) {
        throw new Error('The voice catalog response is invalid.');
      }
      return body;
    };

    const loadReferences = async (): Promise<VoiceReferencesResponse> => {
      const query = new URLSearchParams({ workspaceId });
      const response = await fetch(
        `/api-next/local-tts/references?${query.toString()}`,
        {
          method: 'GET',
          cache: 'no-store',
          headers,
        }
      );
      const body = (await response.json()) as
        | VoiceReferencesResponse
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          'error' in body && body.error
            ? body.error
            : `Workspace audio reference request failed (HTTP ${response.status}).`
        );
      }
      if (
        !('references' in body) ||
        body.contract !== 'video-ware.local-tts.references.v1' ||
        body.workspaceId !== workspaceId ||
        !Array.isArray(body.references)
      ) {
        throw new Error('The workspace audio reference response is invalid.');
      }
      return body;
    };

    setProfilesLoading(true);
    setReferencesLoading(true);
    void Promise.allSettled([loadVoiceCatalog(), loadReferences()])
      .then(([voiceResult, referenceResult]) => {
        if (cancelled) return;

        if (voiceResult.status === 'fulfilled') {
          const loadedProfiles = voiceResult.value.profiles;
          setProfiles(loadedProfiles);
          setVoiceProfileId(current =>
            loadedProfiles.some(profile => profile.id === current)
              ? current
              : loadedProfiles[0]?.id ?? ''
          );
          if (loadedProfiles.length === 0) {
            toast.error('Video Ware has no local voice presets configured.');
          }
        } else {
          toast.error(
            voiceResult.reason instanceof Error
              ? voiceResult.reason.message
              : 'Failed to load voice profiles.'
          );
        }

        if (referenceResult.status === 'fulfilled') {
          const loadedReferences = referenceResult.value.references;
          setReferences(loadedReferences);
          setReferenceMediaId(current =>
            current === 'none' ||
            loadedReferences.some(reference => reference.id === current)
              ? current
              : 'none'
          );
        } else {
          setReferences([]);
          toast.error(
            referenceResult.reason instanceof Error
              ? referenceResult.reason.message
              : 'Failed to load workspace audio references.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setProfilesLoading(false);
          setReferencesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, workspaceId]);

  const parsedSeed = Number(seed);
  const canSubmit =
    text.trim().length > 0 &&
    text.length <= 20_000 &&
    voiceProfileId.length > 0 &&
    seed.trim().length > 0 &&
    Number.isSafeInteger(parsedSeed) &&
    parsedSeed >= 0 &&
    instruction.length <= 2_000 &&
    !submitting &&
    !profilesLoading &&
    !referencesLoading &&
    (referenceMediaId === 'none' ||
      references.some(reference => reference.id === referenceMediaId));

  const handleSubmit = async () => {
    if (!canSubmit) return;

    const payload: GenerateSpeechPayload = {
      text: text.trim(),
      voiceProfileId,
      seed: parsedSeed,
      ...(instruction.trim()
        ? { instruction: instruction.trim() }
        : {}),
      ...(referenceMediaId !== 'none' ? { referenceMediaId } : {}),
    };

    setSubmitting(true);
    try {
      const task = await taskMutator.createGenerateSpeechTask(
        workspaceId,
        userId,
        payload
      );
      setActiveTaskId(task.id);
      toast.success('Narration task queued.');
      setOpen(false);
      setText('');
      setInstruction('');
      setSeed('42');
      setReferenceMediaId('none');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to create narration task.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="outline"
        className="w-full sm:w-auto"
        onClick={() => setOpen(true)}
      >
        <Mic2 className="mr-2 h-4 w-4" />
        Generate Voice-over
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <WandSparkles className="h-5 w-5" />
              Generate local voice-over
            </DialogTitle>
            <DialogDescription>
              Generate narration with the local VoxCPM2 runtime managed by Video Ware. The resulting WAV is added to this workspace as ordinary
              audio media.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="voiceover-text" className="text-sm font-medium">
                Narration text
              </label>
              <Textarea
                id="voiceover-text"
                value={text}
                onChange={event => setText(event.target.value)}
                placeholder="Write the text to be spoken..."
                rows={7}
                maxLength={20_000}
                disabled={submitting}
              />
              <p className="text-xs text-muted-foreground text-right">
                {text.length.toLocaleString()} / 20,000
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label htmlFor="voiceover-profile" className="text-sm font-medium">
                  Voice direction
                </label>
                <Select
                  value={voiceProfileId}
                  onValueChange={setVoiceProfileId}
                  disabled={
                    profilesLoading ||
                    profiles.length === 0 ||
                    submitting ||
                    referenceMediaId !== 'none'
                  }
                >
                  <SelectTrigger id="voiceover-profile">
                    <SelectValue
                      placeholder={
                        profilesLoading ? 'Loading profiles…' : 'Select a voice'
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {profiles.map(profile => (
                      <SelectItem key={profile.id} value={profile.id}>
                        {profile.name}
                        {profile.language ? ` · ${profile.language}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <label htmlFor="voiceover-seed" className="text-sm font-medium">
                  Seed
                </label>
                <Input
                  id="voiceover-seed"
                  type="number"
                  min={0}
                  step={1}
                  value={seed}
                  onChange={event => setSeed(event.target.value)}
                  disabled={submitting}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="voiceover-reference" className="text-sm font-medium">
                Speaker reference (optional)
              </label>
              <Select
                value={referenceMediaId}
                onValueChange={setReferenceMediaId}
                disabled={referencesLoading || submitting}
              >
                <SelectTrigger id="voiceover-reference">
                  <SelectValue
                    placeholder={
                      referencesLoading
                        ? 'Loading workspace audio…'
                        : 'Use the selected voice profile'
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">
                    No reference — use voice description
                  </SelectItem>
                  {references.map(reference => (
                    <SelectItem key={reference.id} value={reference.id}>
                      {reference.name} · {reference.durationSeconds.toFixed(1)}s
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Select an existing WAV, MP3 or FLAC audio item from this workspace. The reference sets speaker identity; the voice direction above is not applied while it is selected. Delivery instruction remains active. The first 30 seconds are used, and the worker checks workspace access and file bytes again before synthesis.
                {references.length === 0 && !referencesLoading
                  ? ' No eligible audio items are currently available.'
                  : ''}
              </p>
            </div>

            <div className="space-y-2">
              <label htmlFor="voiceover-instruction" className="text-sm font-medium">
                Delivery instruction (optional)
              </label>
              <Input
                id="voiceover-instruction"
                value={instruction}
                maxLength={2_000}
                onChange={event => setInstruction(event.target.value)}
                placeholder="e.g. Calm, measured documentary narration"
                disabled={submitting}
              />
            </div>

          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={!canSubmit}
            >
              {submitting ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              {submitting ? 'Queuing…' : 'Generate voice-over'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {activeTaskId ? (
        <div
          className="w-full max-w-sm rounded-md border bg-muted/30 p-3 text-sm space-y-2"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center justify-between gap-3">
            <p className="font-medium">Voice-over task</p>
            <Link
              href={`/ws/${workspaceId}/tasks/${activeTaskId}`}
              className="text-primary underline underline-offset-2"
            >
              View task
            </Link>
          </div>
          {activeTaskLoading ? (
            <p className="text-muted-foreground">Loading task status…</p>
          ) : activeTaskError ? (
            <p className="text-destructive">{activeTaskError}</p>
          ) : !activeTask ? (
            <p className="text-muted-foreground">
              Task status is unavailable. Open Task details to refresh it.
            </p>
          ) : (
            <>
              <p className="text-muted-foreground">
                Status:{' '}
                <span className="font-medium text-foreground">
                  {activeTask.status}
                </span>
              </p>
              {activeTask.status === 'queued' ? (
                <p className="text-muted-foreground">
                  Waiting for a speech worker to start the task.
                </p>
              ) : null}
              {activeTask.status === 'running' ? (
                <p className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  The local VoxCPM2 runtime is generating audio. Exact percentage is not currently exposed.
                </p>
              ) : null}
              {activeTask.status === 'success' ? (
                <p className="text-muted-foreground">
                  Synthesis finished. The audio link will appear in Task details
                  after the normal Media ingest completes.
                </p>
              ) : null}
              {(activeTask.status === 'failed' || activeTask.status === 'canceled') ? (
                <p className="text-destructive whitespace-pre-wrap break-words">
                  {activeTask.errorLog ||
                    'The voice-over task did not complete. Open Task details for the full result.'}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
