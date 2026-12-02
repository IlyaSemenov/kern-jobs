import { defineConfig } from "vitepress"

export default defineConfig({
  title: "kern-jobs",
  description:
    "A type-safe PostgreSQL job queue for TypeScript with transactional enqueue, deduplication, debouncing, batching, recurring jobs, and lease-based recovery. No Redis required.",
  // Served from https://ilyasemenov.github.io/kern-jobs/
  base: "/kern-jobs/",
  cleanUrls: true,
  lastUpdated: true,
  transformHead: ({ siteData, title, description }) => [
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:site_name", content: siteData.title }],
    ["meta", { property: "og:title", content: title }],
    ["meta", { property: "og:description", content: description }],
  ],
  themeConfig: {
    nav: [
      { text: "Docs", link: "/getting-started" },
      {
        text: "Kern",
        items: [
          { text: "Kern Libraries", link: "https://ilyasemenov.github.io/kern-orm/ecosystem" },
          { text: "ORM", link: "https://ilyasemenov.github.io/kern-orm/orm/getting-started" },
          {
            text: "Database",
            link: "https://ilyasemenov.github.io/kern-orm/database/getting-started",
          },
          {
            text: "Migrations",
            link: "https://ilyasemenov.github.io/kern-orm/migrations/getting-started",
          },
        ],
      },
    ],
    sidebar: [
      {
        text: "Introduction",
        items: [
          { text: "Getting Started", link: "/getting-started" },
          { text: "Comparison", link: "/comparison" },
          { text: "Database Clients and Transactions", link: "/database-clients" },
        ],
      },
      {
        text: "Tasks",
        items: [
          { text: "Defining Tasks", link: "/tasks/" },
          { text: "Enqueueing Jobs", link: "/tasks/enqueue" },
          { text: "Scheduling Recurring Jobs", link: "/tasks/schedules" },
          { text: "Deduplication and Debouncing", link: "/tasks/keys" },
          { text: "Sequential Queues", link: "/tasks/queues" },
          { text: "Priorities", link: "/tasks/priorities" },
          { text: "Scopes", link: "/tasks/scopes" },
        ],
      },
      {
        text: "Workers",
        items: [
          { text: "Running Workers", link: "/workers/" },
          { text: "Writing Handlers", link: "/workers/handlers" },
          { text: "Polling and Notifications", link: "/workers/polling" },
          { text: "Retries", link: "/workers/retries" },
          { text: "Failure Handlers", link: "/workers/failure-handlers" },
          { text: "Leases", link: "/workers/leases" },
          { text: "Graceful Shutdown", link: "/workers/stopping" },
        ],
      },
      {
        text: "Operations",
        items: [
          { text: "Managing Jobs", link: "/operations/managing-jobs" },
          { text: "Monitoring", link: "/operations/monitoring" },
          { text: "Updating kern-jobs", link: "/operations/updating-kern-jobs" },
          { text: "Changing Tasks", link: "/operations/changing-tasks" },
        ],
      },
      { text: "Testing", link: "/testing/" },
      {
        text: "Migrating",
        items: [{ text: "From Graphile Worker", link: "/migrating/graphile-worker" }],
      },
    ],
    search: { provider: "local" },
    editLink: {
      pattern: "https://github.com/IlyaSemenov/kern-jobs/edit/main/docs/:path",
    },
    socialLinks: [{ icon: "github", link: "https://github.com/IlyaSemenov/kern-jobs" }],
  },
})
