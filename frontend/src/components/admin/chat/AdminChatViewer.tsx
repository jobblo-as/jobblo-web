import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { ChatReviewHeader } from './ChatReviewHeader';
import { ChatParticipantsCard } from './ChatParticipantsCard';
import { ChatRelatedRecordsCard } from './ChatRelatedRecordsCard';
import { AdminMessageBubble } from './AdminMessageBubble';
import { EmptyState, Section, StatusBadge } from '../../developer/kit';
import { liftChatRestriction, type AdminChatDetailResponse } from '../../../api/admin/chats';
import { AdminConfirmDialog } from '../AdminConfirmDialog';
import { Button } from '../../developer/ui/button';
import { Textarea } from '../../developer/ui/textarea';
import { getErrorMessage } from '../../../utils/getErrorMessage';

interface AdminChatViewerProps {
  data: AdminChatDetailResponse;
  highlightMessageId?: string | null;
  onClear?: () => void;
  onSearchAnother?: () => void;
  reportSummary?: React.ReactNode;
}

export function AdminChatViewer({
  data,
  highlightMessageId,
  onClear,
  onSearchAnother,
  reportSummary,
}: AdminChatViewerProps) {
  const { chat, participants, relatedRecords, messages } = data;
  const highlightRef = useRef<HTMLDivElement>(null);

  // Guard — participants/relatedRecords may be missing if the API shape differs
  const safeParticipants = participants ?? { customer: null, provider: null };
  const safeRecords = relatedRecords ?? {};
  const safeMessages = messages ?? [];
  const customerId = safeParticipants.customer?._id;

  // Scroll to highlighted message after render
  useEffect(() => {
    if (highlightMessageId) {
      const el = document.getElementById(`msg-${highlightMessageId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [highlightMessageId, messages]);

  return (
    <div className="space-y-4">
      {/* Header — with Clear / Search Another buttons */}
      <ChatReviewHeader chat={chat} onClear={onClear} onSearchAnother={onSearchAnother} />

      {/* Two-column layout on large screens */}
      <div className="grid gap-4 lg:grid-cols-3">
        {/* Messages — left 2/3 */}
        <div className="lg:col-span-2 space-y-4">
          {/* Report summary panel (when opened from a report link) */}
          {reportSummary && <Section title="Rapport-sammendrag">{reportSummary}</Section>}

          {/* Messages */}
          <Section
            title={`Meldinger (${safeMessages.length})`}
            action={<StatusBadge status="read_only" tone="warning" label="Kun lesing" />}
          >
            <div
              ref={highlightRef}
              className="max-h-[600px] space-y-3 overflow-y-auto"
              aria-label="Chatmeldinger (skrivebeskyttet)"
              aria-live="off"
            >
              {safeMessages.length === 0 ? (
                <EmptyState title="Ingen meldinger i denne chatten." />
              ) : (
                safeMessages.map((msg) => (
                  <AdminMessageBubble
                    key={msg._id}
                    message={msg}
                    customerId={customerId}
                    isHighlighted={!!highlightMessageId && msg._id === highlightMessageId}
                  />
                ))
              )}
            </div>
          </Section>
        </div>

        {/* Sidebar — right 1/3 */}
        <div className="space-y-4">
          {chat.restricted ? <RestrictionCard chatId={chat._id} /> : null}
          <ChatParticipantsCard participants={safeParticipants} />
          <ChatRelatedRecordsCard records={safeRecords as typeof relatedRecords} />
        </div>
      </div>
    </div>
  );
}

/** «Chat begrenset» from a chat report: nobody can write or make a deal until an admin lifts it. */
function RestrictionCard({ chatId }: { chatId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [lifted, setLifted] = useState(false);
  const lift = useMutation({
    mutationFn: () => liftChatRestriction(chatId, reason.trim()),
    onSuccess: () => {
      setLifted(true);
      toast.success('Begrensningen er opphevet.');
      qc.invalidateQueries({ queryKey: ['admin-chat-detail', chatId] });
      qc.invalidateQueries({ queryKey: ['admin-chats'] });
    },
    onError: (e) => toast.error(getErrorMessage(e, 'Kunne ikke oppheve begrensningen.')),
  });
  if (lifted) return null;

  return (
    <Section
      title="Chatten er begrenset"
      action={<StatusBadge status="restricted" tone="danger" label="Begrenset" />}
    >
      <p className="text-sm text-muted-foreground" data-testid="chat-restricted-note">
        Ingen av partene kan sende meldinger, endre pris eller opprette kontrakt.
      </p>
      <AdminConfirmDialog
        isOpen={open}
        onOpenChange={setOpen}
        trigger={
          <Button variant="outline" size="sm" className="mt-3">
            Opphev begrensning
          </Button>
        }
        title="Opphev begrensning"
        description="Partene kan skrive og gjøre avtaler igjen. Handlingen logges med begrunnelsen."
        confirmText="Opphev"
        onConfirm={async () => {
          if (reason.trim().length < 5) {
            toast.error('Skriv en begrunnelse (minst 5 tegn).');
            throw new Error('reason');
          }
          await lift.mutateAsync();
        }}
      >
        <Textarea
          aria-label="Begrunnelse"
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Begrunnelse"
        />
      </AdminConfirmDialog>
    </Section>
  );
}
