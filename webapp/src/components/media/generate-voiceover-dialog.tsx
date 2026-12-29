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
  contract: 'autoactor.tts.v1';
  busy: boolean;
  profiles: VoiceProfileOption[];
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
  const [runtimeBusy, setRuntimeBusy] = useState(false);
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
    const loadProfiles = async () => {
      const token = pb.authStore.token;
      if (!token) {
        toast.error('Your session has expired. Sign in again.');
        setOpen(false);
        return;
      }

      setProfilesLoading(true);
      try {
        const response = await fetch('/api-next/local-tts/voices', {
          method: 'GET',
          cache: 'no-store',
          headers: { Authorization: `Bearer ${token}` },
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
          body.contract !== 'autoactor.tts.v1' ||
          !Array.isArray(body.profiles)
        ) {
          throw new Error('The voice catalog response is invalid.');
        }
        if (cancelled) return;
        setProfiles(body.profiles);
        setRuntimeBusy(body.busy);
        setVoiceProfileId(current =>
          body.profiles.some(profile => profile.id === current)
            ? current
            : body.profiles[0]?.id ?? ''
        );
        if (body.profiles.length === 0) {
          toast.error('AutoActor has no approved, available voice profiles.');
        }
      } catch (error) {
        if (!cancelled) {
          toast.error(
            error instanceof Error ? error.message : 'Failed to load voice profiles.'
          );
        }
      } finally {
        if (!cancelled) setProfilesLoading(false);
      }
    };

    void loadProfiles();
    return () => {
      cancelled = true;
    };
  }, [open]);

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
    !runtimeBusy;

  const handleSubmit = async () => {
    if (!canSubmit) return;

    const payload: GenerateSpeechPayload = {
      text: text.trim(),
      voiceProfileId,
      seed: parsedSeed,
      ...(instruction.trim()
        ? { instruction: instruction.trim() }
        : {}),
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
              Generate narration with a locally running AutoActor/VoxCPM2
              service. The resulting WAV is added to this workspace as ordinary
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
                  Voice profile
                </label>
                <Select
                  value={voiceProfileId}
                  onValueChange={setVoiceProfileId}
                  disabled={profilesLoading || profiles.length === 0 || submitting}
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

            {runtimeBusy ? (
              <p className="text-sm text-amber-600">
                AutoActor is currently generating another voice-over. Try again
                after it becomes available.
              </p>
            ) : null}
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
                  VoxCPM2 is generating audio. Exact percentage is not exposed
                  by the current AutoActor API.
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
