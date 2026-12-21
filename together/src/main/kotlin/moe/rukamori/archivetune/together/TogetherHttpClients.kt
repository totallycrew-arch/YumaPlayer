/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by Ac Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

import io.ktor.client.HttpClient
import io.ktor.client.HttpClientConfig
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.engine.okhttp.OkHttpConfig
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.ExecutorService
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Pure-JVM counterpart of the app's `SharedHttpClients`.
 *
 * Keeps one shared OkHttp dispatcher/connection pool for the Together REST and WebSocket
 * clients so repeated sessions do not leak executors or connections. Platform modules cannot
 * depend on `:app`, so the same non-closing wrapper lives here.
 */
object TogetherHttpClients {
    private val threadCounter = AtomicInteger(0)

    private val threadFactory = ThreadFactory { runnable ->
        Thread(runnable, "TogetherHttp-${threadCounter.incrementAndGet()}").apply {
            isDaemon = true
        }
    }

    private val sharedExecutor: ExecutorService =
        NonClosingExecutorService(
            ThreadPoolExecutor(
                0,
                Int.MAX_VALUE,
                60L,
                TimeUnit.SECONDS,
                SynchronousQueue(),
                threadFactory,
            ),
        )

    private val sharedDispatcher = Dispatcher(sharedExecutor)
    private val sharedConnectionPool = ConnectionPool()

    val baseOkHttpClient: OkHttpClient =
        OkHttpClient.Builder()
            .dispatcher(sharedDispatcher)
            .connectionPool(sharedConnectionPool)
            .build()

    fun newOkHttpClient(configure: OkHttpClient.Builder.() -> Unit = {}): OkHttpClient =
        baseOkHttpClient.newBuilder().apply(configure).build()

    fun newKtorClient(
        okHttp: OkHttpClient,
        configure: HttpClientConfig<OkHttpConfig>.() -> Unit = {},
    ): HttpClient =
        HttpClient(OkHttp) {
            engine {
                preconfigured = okHttp
            }
            configure()
        }

    fun newKtorClient(
        okHttpConfigure: OkHttpClient.Builder.() -> Unit = {},
        configure: HttpClientConfig<OkHttpConfig>.() -> Unit = {},
    ): HttpClient = newKtorClient(newOkHttpClient(okHttpConfigure), configure)

    /**
     * Ktor's OkHttpEngine shuts down the dispatcher's ExecutorService when a wrapper
     * HttpClient is closed, even when constructed with `preconfigured`. Wrapping the
     * shared executor prevents closing one wrapper from killing the global pool.
     */
    private class NonClosingExecutorService(
        private val delegate: ExecutorService,
    ) : AbstractExecutorService() {
        override fun shutdown() = Unit

        override fun shutdownNow(): MutableList<Runnable> = mutableListOf()

        override fun isShutdown(): Boolean = false

        override fun isTerminated(): Boolean = false

        override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = false

        override fun execute(command: Runnable) {
            delegate.execute(command)
        }
    }
}
