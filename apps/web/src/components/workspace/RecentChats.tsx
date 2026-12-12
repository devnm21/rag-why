import type { ConversationSummary } from "@rag/shared";
import { Trash2 } from "lucide-react";
import React from "react";

type RecentChatsProps = {
  conversations: readonly ConversationSummary[];
  ready: boolean;
  activeConversationId: string | null;
  onOpenConversation: (conversationId: string) => void;
  onDeleteConversation: (conversationId: string) => void;
};

function conversationLabel(conversation: ConversationSummary): string {
  const title = conversation.title.trim();
  return title.length > 0 ? title : "New chat";
}

export function RecentChats({
  conversations,
  ready,
  activeConversationId,
  onOpenConversation,
  onDeleteConversation,
}: RecentChatsProps) {
  if (conversations.length === 0 && !ready) {
    return null;
  }
  return (
    <section className="ws-recent">
      <h2 className="ws-section-heading">Recent chats</h2>
      {conversations.length === 0 ? (
        <p className="ws-recent-empty">No saved chats yet.</p>
      ) : (
        <ul className="ws-recent-list">
          {conversations.map((conversation) => {
            const label = conversationLabel(conversation);
            const active = conversation.id === activeConversationId;
            return (
              <li key={conversation.id} className="ws-recent-row">
                <button
                  type="button"
                  className="ws-recent-main"
                  aria-current={active ? "true" : undefined}
                  onClick={() => onOpenConversation(conversation.id)}
                >
                  <span className="ws-recent-title" title={label}>{label}</span>
                </button>
                <button
                  type="button"
                  className="ws-icon-button ws-recent-delete"
                  aria-label={`Delete chat ${label}`}
                  onClick={() => onDeleteConversation(conversation.id)}
                >
                  <Trash2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
