//! Bounded native work with asynchronous backpressure and cancellation.
#[cfg(not(target_arch = "wasm32"))]
mod native;

pub(crate) async fn run<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        native::run(work).await
    }
    #[cfg(target_arch = "wasm32")]
    {
        Ok(work())
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use std::{
        future::Future,
        sync::Arc,
        task::{Context, Poll, Wake, Waker},
    };

    struct TestWake(std::thread::Thread);
    impl Wake for TestWake {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }

    #[test]
    fn native_work_does_not_block_the_callers_first_poll() {
        let caller = std::thread::current().id();
        let (release, wait) = std::sync::mpsc::channel();
        let mut future = Box::pin(run(move || {
            wait.recv().unwrap();
            std::thread::current().id()
        }));
        let waker = Waker::from(Arc::new(TestWake(std::thread::current())));
        let mut context = Context::from_waker(&waker);
        assert!(matches!(future.as_mut().poll(&mut context), Poll::Pending));
        release.send(()).unwrap();
        loop {
            match future.as_mut().poll(&mut context) {
                Poll::Ready(result) => {
                    assert_ne!(result.unwrap(), caller);
                    break;
                }
                Poll::Pending => std::thread::park(),
            }
        }
    }
}
