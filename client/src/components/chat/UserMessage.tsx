import React from 'react';
import type { Message } from '@shared/types';

export function UserMessage({ message }: { message: Message }) {
  return (
    <div className="message user">
      <div className="role">You</div>
      <div className="content">{message.content}</div>
    </div>
  );
}
