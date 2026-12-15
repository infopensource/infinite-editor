// The host keeps attachment grants and change references in memory. Only the
// transcript and resumable text queue belong in the local conversation archive.
export class Conversations {
  constructor(storage, requestedId) {
    this.storage = storage;
    const archive = storage.get('conversations', {});
    this.id = requestedId || archive.active || Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    this.record = archive.threads?.[this.id];
    this.options = [];
    this.updateOptions(archive.threads || {});
  }

  updateOptions(threads) {
    this.options = Object.entries(threads)
      .sort(([, a], [, b]) => b.updated - a.updated)
      .map(([id, record]) => ({
        id, title: record.messages.find(item => item.role === 'user')?.content.trim().replace(/\s+/g, ' ').slice(0, 48) || '新会话',
      }));
    if (!this.options.some(item => item.id === this.id)) this.options.unshift({ id: this.id, title: '新会话' });
  }

  async save(messages, queue, interrupted) {
    const archive = this.storage.get('conversations', {});
    const threads = archive.threads || {};
    threads[this.id] = {
      messages: messages.map(({ role, content }) => ({ role, content })),
      queue: queue.filter(item => !item.context?.token).map(({ value }) => ({ value })),
      interrupted, updated: Date.now(),
    };
    this.updateOptions(threads);
    await this.storage.update('conversations', { active: this.id, threads });
  }
}
