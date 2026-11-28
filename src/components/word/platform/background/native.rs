use futures_channel::oneshot;
use std::{
    collections::{HashMap, VecDeque},
    future::poll_fn,
    sync::{Arc, Condvar, Mutex, OnceLock},
    task::{Context, Poll, Waker},
};

const WORKER_COUNT: usize = 2;
const QUEUE_CAPACITY: usize = 2;
type Work = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct Queue {
    next_id: u64,
    jobs: VecDeque<(u64, Work)>,
    // Waiting futures own their payloads, so dropping one frees its document
    // even when both workers are occupied. The pool only retains their wakers.
    waiting: HashMap<u64, Waker>,
}

#[derive(Default)]
struct Pool {
    queue: Mutex<Queue>,
    ready: Condvar,
}

impl Pool {
    fn shared() -> Arc<Self> {
        static POOL: OnceLock<Arc<Pool>> = OnceLock::new();
        POOL.get_or_init(|| {
            let pool = Arc::new(Self::default());
            for index in 0..WORKER_COUNT {
                let pool = pool.clone();
                std::thread::Builder::new()
                    .name(format!("document-worker-{index}"))
                    .spawn(move || loop {
                        let (work, wakers) = {
                            let mut queue = pool.queue.lock().unwrap();
                            while queue.jobs.is_empty() {
                                queue = pool.ready.wait(queue).unwrap();
                            }
                            let (_, work) = queue.jobs.pop_front().unwrap();
                            let wakers: Vec<_> = queue.waiting.drain().map(|(_, w)| w).collect();
                            (work, wakers)
                        };
                        wake_all(wakers);
                        work();
                    })
                    .expect("start document worker");
            }
            pool
        })
        .clone()
    }
}

fn wake_all(wakers: Vec<Waker>) {
    // Waking may schedule a poll immediately. Never hold the queue lock here.
    for waker in wakers {
        waker.wake();
    }
}

struct Submission {
    pool: Arc<Pool>,
    id: u64,
    work: Option<Work>,
}

impl Submission {
    fn new(pool: Arc<Pool>, work: Work) -> Self {
        let id = {
            let mut queue = pool.queue.lock().unwrap();
            let id = queue.next_id;
            queue.next_id = id.wrapping_add(1);
            id
        };
        Self {
            pool,
            id,
            work: Some(work),
        }
    }

    fn enqueue(&mut self, cx: &mut Context<'_>) -> Poll<()> {
        let mut queue = self.pool.queue.lock().unwrap();
        if queue.jobs.len() == QUEUE_CAPACITY {
            queue.waiting.insert(self.id, cx.waker().clone());
            return Poll::Pending;
        }
        queue.waiting.remove(&self.id);
        queue.jobs.push_back((self.id, self.work.take().unwrap()));
        drop(queue);
        self.pool.ready.notify_one();
        Poll::Ready(())
    }
}

impl Drop for Submission {
    fn drop(&mut self) {
        let (removed, wakers) = {
            let mut queue = self.pool.queue.lock().unwrap();
            queue.waiting.remove(&self.id);
            let index = queue.jobs.iter().position(|(id, _)| *id == self.id);
            let removed = index.and_then(|index| queue.jobs.remove(index));
            let wakers = if removed.is_some() {
                queue.waiting.drain().map(|(_, w)| w).collect()
            } else {
                Vec::new()
            };
            (removed, wakers)
        };
        // Release canceled document snapshots immediately, outside the lock.
        drop(removed);
        wake_all(wakers);
    }
}

pub(super) async fn run<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (sender, receiver) = oneshot::channel();
    let mut submission = Submission::new(
        Pool::shared(),
        Box::new(move || {
            if sender.is_canceled() {
                return;
            }
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work))
                .map_err(|_| "后台文档处理失败".to_string());
            let _ = sender.send(result);
        }),
    );
    poll_fn(|cx| submission.enqueue(cx)).await;
    let result = receiver.await.map_err(|_| "后台文档任务已结束".to_string());
    // Keep cancellation ownership until the result has been received.
    drop(submission);
    result?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::atomic::{AtomicUsize, Ordering},
        task::Wake,
    };

    #[derive(Default)]
    struct WakeCount(AtomicUsize);

    impl Wake for WakeCount {
        fn wake(self: Arc<Self>) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn queue_applies_backpressure_and_cancellation_releases_payloads() {
        // No worker threads: leave the queue full for deterministic assertions.
        let pool = Arc::new(Pool::default());
        let wake = Arc::new(WakeCount::default());
        let waker = Waker::from(wake.clone());
        let mut cx = Context::from_waker(&waker);
        let payload = Arc::new(());
        let captured = payload.clone();
        let mut first = Submission::new(pool.clone(), Box::new(move || drop(captured)));
        let mut second = Submission::new(pool.clone(), Box::new(|| {}));
        let mut waiting = Submission::new(pool.clone(), Box::new(|| {}));
        assert!(first.enqueue(&mut cx).is_ready());
        assert!(second.enqueue(&mut cx).is_ready());
        assert!(waiting.enqueue(&mut cx).is_pending());
        assert_eq!(pool.queue.lock().unwrap().jobs.len(), QUEUE_CAPACITY);
        assert_eq!(Arc::strong_count(&payload), 2);

        drop(first);
        assert_eq!(Arc::strong_count(&payload), 1);
        assert_eq!(wake.0.load(Ordering::SeqCst), 1);
        assert!(waiting.enqueue(&mut cx).is_ready());
        assert_eq!(pool.queue.lock().unwrap().jobs.len(), QUEUE_CAPACITY);
        drop((second, waiting));
        assert!(pool.queue.lock().unwrap().jobs.is_empty());
    }

    #[test]
    fn canceled_waiters_release_their_payload_and_waker() {
        let pool = Arc::new(Pool::default());
        let waker = Waker::from(Arc::new(WakeCount::default()));
        let mut cx = Context::from_waker(&waker);
        let mut active = Vec::new();
        for _ in 0..QUEUE_CAPACITY {
            let mut job = Submission::new(pool.clone(), Box::new(|| {}));
            assert!(job.enqueue(&mut cx).is_ready());
            active.push(job);
        }
        let payload = Arc::new(());
        for _ in 0..100 {
            let captured = payload.clone();
            let mut job = Submission::new(pool.clone(), Box::new(move || drop(captured)));
            assert!(job.enqueue(&mut cx).is_pending());
            drop(job);
        }
        assert_eq!(Arc::strong_count(&payload), 1);
        let queue = pool.queue.lock().unwrap();
        assert!(queue.waiting.is_empty());
        assert_eq!(queue.jobs.len(), QUEUE_CAPACITY);
    }
}
