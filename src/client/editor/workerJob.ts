/** Gives a worker one job. When it fails it is ended and `failed` is called; whoever has all he wants ends it himself. */
export function startJob<Answer>(worker: Worker, request: unknown, answered: (answer: Answer, worker: Worker) => void, failed: (worker: Worker) => void): Worker {
  worker.onmessage = ({ data }: MessageEvent<Answer>) => answered(data, worker);
  worker.onerror = worker.onmessageerror = () => {
    worker.terminate();
    failed(worker);
  };
  try { worker.postMessage(request); }
  catch (error) { worker.terminate(); throw error; }
  return worker;
}
