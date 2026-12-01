package com.queryeer.backend.core.metadata;

import java.util.ArrayDeque;
import java.util.Queue;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

/**
 * Runs tasks one at a time, in order, on a shared executor: one file's writer queue on the store's pool. A task that throws, even an Error, doesn't stop the queue; a hand-off the executor rejects (it
 * was shut down) fails the task given and leaves the queue usable.
 */
final class SerialExecutor implements Executor
{
    private final Executor delegate;
    private final Queue<Runnable> tasks = new ArrayDeque<>();
    private boolean running;

    SerialExecutor(Executor delegate)
    {
        this.delegate = delegate;
    }

    @Override
    public void execute(Runnable task)
    {
        synchronized (this)
        {
            tasks.add(task);
            if (running)
            {
                return;
            }
            running = true;
        }
        try
        {
            delegate.execute(this::drain);
        }
        catch (RejectedExecutionException e)
        {
            synchronized (this)
            {
                tasks.remove(task);
                running = false;
            }
            throw e;
        }
    }

    private void drain()
    {
        while (true)
        {
            Runnable task;
            synchronized (this)
            {
                task = tasks.poll();
                if (task == null)
                {
                    running = false;
                    return;
                }
            }
            try
            {
                task.run();
            }
            catch (Throwable e)
            {
                // A task reports its own failure through its future; the queue goes on
            }
        }
    }
}
