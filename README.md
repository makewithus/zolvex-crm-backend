# ZOLVEX CRM — Enterprise Field Service Management & Omnichannel CRM Platform

[![Node](https://img.shields.io/badge/node-%3E%3D20.x-green?style=flat-square&logo=node.js)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/typescript-v6.0-blue?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![Express](https://img.shields.io/badge/express-v5.2-lightgrey?style=flat-square&logo=express)](https://expressjs.com/)
[![Prisma](https://img.shields.io/badge/prisma-v5.22-teal?style=flat-square&logo=prisma)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/postgresql-16%2B-blue?style=flat-square&logo=postgresql)](https://www.postgresql.org/)
[![React](https://img.shields.io/badge/react-v19.2-cyan?style=flat-square&logo=react)](https://react.dev/)
[![Vite](https://img.shields.io/badge/vite-v8.1-purple?style=flat-square&logo=vite)](https://vitejs.dev/)
[![TailwindCSS](https://img.shields.io/badge/tailwindcss-v3.4-38bdf8?style=flat-square&logo=tailwindcss)](https://tailwindcss.com/)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

**ZOLVEX CRM** is a production-grade, multi-city Field Service Management (FSM) and Omnichannel CRM platform. Built for high-volume residential and commercial service operations—including HVAC servicing, water tank sanitization, pest control, electrical maintenance, and deep cleaning—ZOLVEX integrates the complete **Lead-to-Cash** lifecycle into a unified, event-driven architecture.

The platform natively bridges real-time Meta Click-to-WhatsApp (CTWA) lead capture, two-way WhatsApp business messaging, multi-city dispatching, mobile technician proof-of-work captures, automated dual-tax GST invoicing, and executive financial reporting while guaranteeing strict state-machine integrity and audit trails.

---

## Table of Contents

- [Industry Problem Statement](#industry-problem-statement)
- [Key Features & Capabilities](#key-features--capabilities)
- [System Architecture](#system-architecture)
- [Database Schema & ERD](#database-schema--erd)
- [Indexing Strategy & Query Optimization](#indexing-strategy--query-optimization)
- [Core Lifecycles & Sequence Workflows](#core-lifecycles--sequence-workflows)
  - [1. Meta CTWA Ingestion & Conversions API (CAPI) Loop](#1-meta-ctwa-ingestion--conversions-api-capi-loop)
  - [2. Booking-to-Job Dispatch & Cascade Cancellation](#2-booking-to-job-dispatch--cascade-cancellation)
  - [3. GST Dual-Tax Billing & Partial-Payment Ledger](#3-gst-dual-tax-billing--partial-payment-ledger)
- [Engineering Decisions & Technical Trade-offs](#engineering-decisions--technical-trade-offs)
- [Tech Stack & Package Versions](#tech-stack--package-versions)
- [Project Directory Structure](#project-directory-structure)
- [Installation & Getting Started](#installation--getting-started)
- [Environment Configuration](#environment-configuration)
- [Testing & Quality Assurance](#testing--quality-assurance)
- [API Reference](#api-reference)
- [Security & Defense-in-Depth](#security--defense-in-depth)
- [Known Limitations & Scaling Path](#known-limitations--scaling-path)
- [Roadmap](#roadmap)
- [Authors & License](#authors--license)

---

## Industry Problem Statement

High-volume field service businesses routinely encounter compounding operational failures due to fragmented software tooling:

1. **Attribution Blindspots**: Ad spend on Meta (Facebook & Instagram Click-to-WhatsApp) is decoupled from offline billing. Businesses cannot track true Return on Ad Spend (ROAS) because conversions occur days after the initial chat.
2. **Dispatch Bottlenecks & No-Shows**: Without automated acceptance alerts, territory validation, and supervisor escalations, unacknowledged bookings stall in queues without managerial visibility.
3. **GST Invoicing & Compliance Risk**: Manual invoicing across state boundaries leads to severe tax discrepancies between Intra-state (CGST + SGST) and Inter-state (IGST) transactions, non-sequential numbering gaps, and audit exposure.
4. **State Desynchronization & Cascade Leaks**: Cancelling a customer appointment often leaves the field technician dispatched, causing wasted transit costs, customer friction, and distorted operational KPIs.
5. **Worker Concurrency Races**: Multiple background workers polling overdue reminders or escalation queues can claim the same notification event simultaneously, spamming clients and technicians.

**ZOLVEX CRM resolves these systemic failures** through an in-process asynchronous EventBus, optimistic database-level task locks (`locked_at`, `locked_by`), a strict Job Finite State Machine (FSM), raw-body HMAC webhook validation, and automated PDF compilation with Cloudflare R2 cloud storage.

---

## Key Features & Capabilities

### Omnichannel Customer Engagement & WhatsApp CRM
- **Bidirectional WhatsApp Inbox**: Operational messaging interface powered by Meta WhatsApp Cloud API (v18.0) supporting inbound text processing, agent replies, message status callbacks (`SENT` $\rightarrow$ `DELIVERED` $\rightarrow$ `READ`), and unread counters.
- **Click-to-WhatsApp (CTWA) Attribution Engine**: Automatically extracts `ctwa_clid`, Ad ID, Campaign ID, and ad creative headline from inbound webhook referral objects (`message.referral`), establishing a 1:1 link between ad clicks and generated Lead entities.
- **Server-to-Server Meta Conversions API (CAPI)**: Transmits offline conversion milestones (`Lead`, `InitiateCheckout`, `Purchase`) directly to the Meta Graph API with SHA-256 hashed customer identifiers without blocking core HTTP transactions.
- **Contextual Notification Renderer**: Compiles template parameters for critical operational triggers: `BOOKING_CONFIRMED`, `BOOKING_REMINDER_24H`, `JOB_ASSIGNMENT_ALERT`, `INVOICE_ISSUED`, and `PAYMENT_RECEIPT`.

### Multi-City Dispatching & Mobile Field Operations
- **Geo-Fenced Service Areas**: Multi-city architecture with polygon-based territory definitions and city-specific pricing override rules.
- **Technician Allocation & Capacity Governance**: Assigns technicians based on skill tags, active rosters, proximity, and daily job thresholds.
- **Strict Job Finite State Machine (FSM)**: Enforces unidirectional transitions:
  $$\text{Pending} \longrightarrow \text{Assigned} \longrightarrow \text{Accepted} \longrightarrow \text{Travelling} \longrightarrow \text{Arrived} \longrightarrow \text{Started} \longrightarrow \text{Completed}$$
  Terminal states (`Completed`, `Cancelled`, `Failed`) lock all mutation routes.
- **Cascade Cancellation Safeguard (BUG-001 Guard)**: When a booking is cancelled, its linked job is cascade-cancelled immediately, and any subsequent attempts to assign, reschedule, or transition the cancelled job are rejected with HTTP 400.
- **Proof-of-Work & Quality Control**: Captures GPS check-in coordinates, customer digital signatures, and uploads Before/After inspection photographs directly to Cloudflare R2 storage.
- **Job Checklist Engine**: Reusable, service-specific operational verification checklists verifying technician adherence prior to task sign-off.

### GST-Compliant Billing, Payments & Finance Suite
- **Dynamic Dual-State GST Engine**: Dynamically matches the customer delivery state against the company's registered origin state (`COMPANY_STATE`, e.g., Maharashtra):
  - **Intra-State**: $9\%\text{ CGST} + 9\%\text{ SGST}$
  - **Inter-State**: $18\%\text{ IGST}$
- **Zero-Gap Sequential Numbering**: Concurrency-safe, chronological formatted codes generated through atomic sequence tables:
  - Bookings: `BOOK-YYYYMM-XXXX`
  - Jobs: `JOB-YYYYMM-XXXX`
  - Invoices: `INV-YYYYMM-XXXX`
  - Receipts: `RCPT-YYYYMM-XXXX`
  - Quotes: `QT-YYYYMM-XXXX`
  - Complaints: `CMP-YYYYMM-XXXX`
  - Expenses: `EXP-YYYYMM-XXXX`
- **Dynamic On-the-Fly PDF Compilation**: Formatted, GST-compliant Tax Invoices and Quotations generated via PDFKit and cached in Cloudflare R2.
- **Multi-Mode Payment Ledger**: Reconciles Cash, UPI, Card, NetBanking, and Cheque payments with tracking across `Unpaid`, `Partial`, and `Paid` states.
- **Expense & Vendor Management**: Records operational expenses by category (`Supplies`, `Travel`, `Maintenance`, `Utilities`), vendor names, receipt images, and managerial approval status.

### Autonomous Background Automation & Workers
- **Decoupled Asynchronous EventBus**: Core CRUD controllers emit lightweight domain events (`Booking.Created`, `Job.Assigned`, `Job.Completed`, `Payment.Received`) without blocking client HTTP responses.
- **Multi-Worker Database Task Sweeper**: Persistent `ScheduledTask` table utilizing atomic database locks (`locked_at`, `locked_by`), preventing duplicate task execution across clustered deployments.
- **Automated Escalation Pipelines**:
  - 30-minute unaccepted job alerts to technicians.
  - 60-minute supervisor escalations for unacknowledged assignments.
  - 24-hour pre-service automated WhatsApp reminders to customers.
  - Daily automated sweeps for overdue invoice collections.
- **Dead-Letter Failure Classification**: Automatically classifies execution errors into `PERMANENT`, `TRANSIENT`, `VALIDATION`, `PROVIDER`, or `INTERNAL` categories for monitoring and diagnostics.

### Customer Governance, Feedback & Complaints
- **Customer Identity Hub**: Centralized customer records aggregating historical bookings, quotes, invoices, lifetime revenue, and multiple saved delivery addresses (`Home`, `Office`, `Site`).
- **Closed-Loop Complaint Desk**: Escalation tickets (`CMP-YYYYMM-XXXX`) linked to bookings, jobs, or invoices with stage timelines and internal resolution notes.
- **Customer Satisfaction (CSAT) Scoring**: Post-completion star ratings (1–5) and qualitative feedback capture linked directly to technician reports.

---

## System Architecture

ZOLVEX CRM is structured as an **Event-Driven Modular Monolith** in TypeScript, providing low latency, in-process event execution, and modular domain separation.

```mermaid
flowchart TD
    subgraph Clients["Presentation & Webhook Ingress"]
        SPA["React 19 SPA (Vite + TanStack Query)"]
        MobileTech["Field Technician Web Client"]
        MetaWebhook["Meta WhatsApp & Ads Webhook Ingress"]
        WebLeadForm["Website Public Form Webhook Ingress"]
    end

    subgraph CoreBackend["ZOLVEX API Monolith (Express 5.2 + TypeScript 6.0)"]
        Ingress["Security & Middleware<br/>Helmet | CORS | Raw-Body Parser | JWT RBAC"]
        
        subgraph DomainControllers["Domain Controllers (27 Route Modules)"]
            LeadCtrl["Lead & Meta CTWA Controller"]
            BookingCtrl["Booking & Dispatch Controller"]
            JobCtrl["Job Execution FSM Controller"]
            InvoiceCtrl["GST Invoice & Payment Controller"]
            ExpenseCtrl["Expense & Finance Controller"]
            WhatsAppCtrl["WhatsApp CRM Inbox Controller"]
            ReportCtrl["Analytics & Reporting Controller"]
        end

        InProcessBus["Asynchronous EventBus (EventEmitter Singleton)"]

        subgraph BackgroundWorkers["Autonomous Background Workers"]
            CronSweeper["Node-Cron Sweeper (ScheduledTask Scanner)"]
            NotificationWorker["Notification Worker (Exponential Backoff)"]
        end
    end

    subgraph StorageLayer["Data & Cloud Storage Tier"]
        Postgres[("PostgreSQL 16 Database<br/>Prisma ORM | B-Tree & Compound Indexes")]
        R2Storage["Cloudflare R2 Object Storage<br/>(Invoice PDFs, Receipts, Job Photos)"]
    end

    subgraph ExternalGateways["External Enterprise Services"]
        MetaGraph["Meta Graph API v18.0<br/>(WhatsApp Cloud & Conversions API CAPI)"]
        SMTPGateway["Nodemailer SMTP Gateway"]
        SMSGateway["Twilio / Textlocal Gateway"]
    end

    Clients -->|HTTPS REST / JWT| Ingress
    MetaWebhook -->|Raw HMAC-SHA256 Webhook| Ingress
    WebLeadForm -->|X-Webhook-Secret Header| Ingress
    Ingress --> DomainControllers

    DomainControllers -->|Prisma Queries| Postgres
    DomainControllers -->|Emit Async Event| InProcessBus

    InProcessBus -.->|Event Subscribers| BackgroundWorkers
    BackgroundWorkers <-->|Atomic Lock & Claim| Postgres

    BackgroundWorkers -->|Dispatch Template Message| MetaGraph
    BackgroundWorkers -->|Dispatch Email| SMTPGateway
    BackgroundWorkers -->|Dispatch SMS| SMSGateway

    InvoiceCtrl -->|Stream Rendered PDF| R2Storage
    JobCtrl -->|Upload Proof-of-Work Media| R2Storage
    ExpenseCtrl -->|Upload Receipt Images| R2Storage
```

---

## Database Schema & ERD

The relational data model is managed with **PostgreSQL** via **Prisma ORM** (`prisma/schema.prisma`). It enforces foreign key constraints, financial snapshot immutability, and state-machine integrity.

```mermaid
erDiagram
    ROLE ||--o{ USER : "assigns"
    CITY ||--o{ SERVICE_AREA : "contains"
    CITY ||--o{ USER : "locates"
    CITY ||--o{ BOOKING : "scopes"
    CITY ||--o{ EXPENSE : "allocates"
    SERVICE ||--o{ PRICING_RULE : "defines"
    
    CUSTOMER ||--o{ CUSTOMER_ADDRESS : "saves"
    CUSTOMER ||--o{ LEAD : "initiates"
    CUSTOMER ||--o{ BOOKING : "reserves"
    CUSTOMER ||--o{ INVOICE : "billed"
    CUSTOMER ||--o{ PAYMENT : "submits"
    CUSTOMER ||--o{ COMPLAINT : "files"
    CUSTOMER ||--o{ QUOTE : "receives"
    CUSTOMER ||--o{ CUSTOMER_FEEDBACK : "submits"

    LEAD ||--o| LEAD_ATTRIBUTION : "attributed by"
    LEAD ||--o| BOOKING : "converts to"
    LEAD ||--o{ QUOTE : "generates"

    BOOKING ||--o| JOB : "spawns"
    BOOKING ||--o| INVOICE : "bills"
    BOOKING ||--o{ BOOKING_HISTORY : "tracks"

    JOB ||--o{ JOB_HISTORY : "audits"
    JOB ||--o{ JOB_MEDIA : "captures"
    JOB ||--o{ JOB_CHECKLIST : "verifies"

    INVOICE ||--o{ INVOICE_ITEM : "itemizes"
    INVOICE ||--o{ INVOICE_HISTORY : "audits"
    INVOICE ||--o{ PAYMENT : "collects"

    PAYMENT ||--o{ PAYMENT_HISTORY : "audits"

    USER ||--o{ BOOKING : "assigned"
    USER ||--o{ JOB : "executes"
    USER ||--o{ EXPENSE : "submits"

    CUSTOMER {
        string id PK
        string phone UK
        string name
        boolean is_repeat_customer
        datetime created_at
    }

    LEAD {
        string id PK
        string phone
        string name
        enum source "Phone, WhatsApp, WebsiteForm, MetaAds, Justdial..."
        enum status "New, Contacted, FollowUp, Qualified, Booked, Lost"
        string customer_id FK
        datetime created_at
    }

    LEAD_ATTRIBUTION {
        string id PK
        string lead_id FK,UK
        string ctwa_clid
        string meta_ad_id
        string meta_campaign_id
        string headline
        datetime resolved_at
    }

    BOOKING {
        string id PK
        string booking_id UK "BOOK-YYYYMM-XXXX"
        string customer_id FK
        string city_id FK
        string service_id FK
        datetime scheduled_date
        decimal base_price
        decimal cgst_amount
        decimal sgst_amount
        decimal igst_amount
        decimal final_amount
        enum status "Draft, Pending, Confirmed, Scheduled, Assigned, InProgress, Completed, Cancelled"
    }

    JOB {
        string id PK
        string job_id UK "JOB-YYYYMM-XXXX"
        string booking_id FK,UK
        string assigned_user_id FK
        enum status "Pending, Assigned, Accepted, Travelling, Arrived, Started, Completed, Cancelled..."
        enum priority "Low, Normal, High, Urgent"
        datetime scheduled_start
        datetime actual_start
        datetime actual_end
        string signature_url
        float latitude
        float longitude
    }

    INVOICE {
        string id PK
        string invoice_number UK "INV-YYYYMM-XXXX"
        string booking_id FK,UK
        decimal base_amount
        decimal total_tax_amount
        decimal final_amount
        decimal amount_paid
        decimal balance_due
        enum payment_status "Unpaid, Partial, Paid"
        enum status "Draft, Issued, Cancelled"
        string pdf_url
    }

    PAYMENT {
        string id PK
        string payment_number UK "RCPT-YYYYMM-XXXX"
        string invoice_id FK
        string customer_id FK
        decimal amount
        enum payment_method "Cash, UPI, BankTransfer, Card, Cheque"
        enum payment_status "Pending, Completed, Failed, Voided"
        datetime payment_date
    }
```

---

## Indexing Strategy & Query Optimization

| Table | Index Columns | Index Type | Query Optimization |
| :--- | :--- | :--- | :--- |
| `Booking` | `[booking_id]` | Unique B-Tree | $O(1)$ lookup for booking identifiers across administrative and customer routes. |
| `Booking` | `[status, scheduled_date]` | Compound B-Tree | High-speed range queries for dispatch views and calendar queries. |
| `Booking` | `[customer_id, created_at]` | Compound B-Tree | Accelerates customer 360-degree timeline lookups and repeat-buyer analysis. |
| `Job` | `[job_id]` | Unique B-Tree | Instant work order resolution for technicians in the field. |
| `Job` | `[status, assigned_user_id]` | Compound B-Tree | Powers the technician mobile app "Assigned Jobs" filter with zero full-table scans. |
| `Job` | `[scheduled_start]` | B-Tree | Accelerates daily calendar slotting and technician availability mapping. |
| `Invoice` | `[status, payment_status]` | Compound B-Tree | Optimizes financial report generation and daily overdue payment scans. |
| `Invoice` | `[customer_phone]` | B-Tree | Enables fast customer phone lookups at administrative billing desks. |
| `ScheduledTask`| `[scheduled_for, locked_at]` | Compound B-Tree | Critical for worker polling: allows multiple workers to find due, unlocked tasks in sub-millisecond time. |
| `ScheduledTask`| `[idempotency_key]` | Unique B-Tree | Guarantees zero duplicate task scheduling for identical lifecycle events. |
| `WhatsAppThread`| `[customer_phone]` | B-Tree | Provides instant conversation resolution upon receiving inbound Meta webhook messages. |
| `WhatsAppThread`| `[status, last_message_at]`| Compound B-Tree | Drives the WhatsApp CRM Inbox sorted by newest active/unread conversation. |
| `LeadAttribution`| `[ctwa_clid]` | B-Tree | Fast attribution matching during conversion event synchronization. |
| `MetaConversionEvent`| `[event_id]` | Unique B-Tree | Prevents duplicate event transmission to the Meta Conversions API. |

---

## Core Lifecycles & Sequence Workflows

### 1. Meta CTWA Ingestion & Conversions API (CAPI) Loop

```mermaid
sequenceDiagram
    autonumber
    actor Customer as User on Meta Ad
    participant Meta as Meta Graph API
    participant CRM as ZOLVEX Webhook Ingress
    participant Bus as In-Process EventBus
    participant Worker as CAPI Automation Handler

    Customer->>Meta: Clicks "Send WhatsApp Message" on Ad
    Meta->>CRM: POST /api/v1/whatsapp-webhook (message + referral)
    CRM->>CRM: Verify X-Hub-Signature-256 (HMAC-SHA256)
    CRM->>CRM: Upsert Customer & WhatsApp Thread
    CRM->>CRM: Create Lead & Save LeadAttribution (ctwa_clid, ad_id)
    CRM->>Bus: Emit Lead.Created { lead_id }
    CRM-->>Meta: 200 OK (Acknowledge Webhook)
    
    Bus->>Worker: Handle Lead.Created
    Worker->>Worker: Retrieve Attribution (check ctwa_clid)
    Worker->>Meta: POST /v18.0/{DATASET_ID}/events (Event: "Lead", ctwa_clid)
    Meta-->>Worker: 200 OK { events_received: 1 }

    Note over Customer,Worker: Offline Lifecycle Progresses (Booking -> Job Completed)

    CRM->>Bus: Emit Job.Completed { booking_id, invoice_id, final_amount }
    Bus->>Worker: Handle Job.Completed
    Worker->>Meta: POST /v18.0/{DATASET_ID}/events (Event: "Purchase", value: final_amount)
    Meta-->>Worker: 200 OK (ROAS Loop Closed)
```

### 2. Booking-to-Job Dispatch & Cascade Cancellation

```mermaid
sequenceDiagram
    autonumber
    actor Dispatcher as City Manager
    participant API as Booking Controller
    participant DB as PostgreSQL
    participant Bus as EventBus
    participant Worker as Operations Worker
    actor Tech as Field Technician

    Dispatcher->>API: POST /api/v1/bookings (Customer, Service, City, Slot)
    API->>DB: Compute GST, snapshot address, write Booking (Status: "Pending")
    API->>Bus: Emit Booking.Created
    API-->>Dispatcher: 201 Created (BOOK-YYYYMM-XXXX)

    Bus->>Worker: Schedule 24H Reminder & send Confirmation via WhatsApp
    
    Dispatcher->>API: PATCH /api/v1/jobs/:id/assign { assigned_user_id }
    API->>DB: Transition Job: "Pending" -> "Assigned"
    API->>Bus: Emit Job.Assigned
    Bus->>Tech: WhatsApp Alert: "New Job Assigned"
    Bus->>Worker: Schedule 30m Acceptance Reminder & 60m Supervisor Escalation

    Tech->>API: PATCH /api/v1/jobs/:id/status { status: "Accepted" }
    API->>DB: Update Job status to "Accepted"
    Note over Tech,API: Tech updates status: Travelling -> Arrived -> Started
    
    alt Customer Cancels Booking Mid-Transit
        Dispatcher->>API: PATCH /api/v1/bookings/:id/cancel
        API->>DB: Set Booking status to "Cancelled"
        API->>DB: Cascade Cancel Job: Set Job status to "Cancelled"
        API->>DB: Reject any further technician assignment/status updates (BUG-001 Guard)
        API-->>Dispatcher: 200 OK (Booking & Job Cascade-Cancelled)
    else Job Runs to Completion
        Tech->>API: POST /api/v1/jobs/:id/photos (Upload Before/After Photos)
        Tech->>API: PATCH /api/v1/jobs/:id/status { status: "Completed" }
        API->>DB: Set Job status to "Completed"
        API->>Bus: Emit Job.Completed
        Bus->>API: Auto-generate Tax Invoice (INV-YYYYMM-XXXX)
        Bus->>Tech: Send Customer Feedback Request via WhatsApp
    end
```

### 3. GST Dual-Tax Billing & Partial-Payment Ledger

```mermaid
sequenceDiagram
    autonumber
    actor Finance as Billing Admin
    participant Svc as Invoice & Tax Service
    participant PDF as PDFKit Compiler
    participant R2 as Cloudflare R2
    participant DB as PostgreSQL

    Finance->>Svc: Trigger Invoice Creation (or Auto-Triggered on Job Completion)
    Svc->>DB: Retrieve Booking & System Settings
    alt Booking.state == SystemSetting.COMPANY_STATE (e.g. "Maharashtra")
        Svc->>Svc: Apply Intra-State GST: CGST (9%) + SGST (9%)
    else Booking.state != SystemSetting.COMPANY_STATE
        Svc->>Svc: Apply Inter-State GST: IGST (18%)
    end
    Svc->>DB: Atomic Next Sequence ("INV-YYYYMM-XXXX")
    Svc->>DB: Save Invoice (status: "Issued", payment_status: "Unpaid", balance_due: Total)
    
    Svc->>PDF: Render GST Tax Invoice Buffer (HSN/SAC, Tax Breakup, Signature)
    PDF->>R2: Stream PutObject(bucket, "invoices/INV-YYYYMM-XXXX.pdf")
    R2-->>Svc: Returns signed public CDN URL
    Svc->>DB: Update Invoice pdf_url
    
    Finance->>Svc: POST /api/v1/payments { invoice_id, amount: 5000, payment_method: "UPI" }
    Svc->>DB: Create Payment ("RCPT-YYYYMM-XXXX")
    Svc->>DB: Update Invoice: amount_paid += 5000, balance_due -= 5000
    alt balance_due > 0
        Svc->>DB: Update Invoice payment_status = "Partial"
    else balance_due == 0
        Svc->>DB: Update Invoice payment_status = "Paid"
    end
    Svc-->>Finance: 200 OK (Payment Recorded & Reconciled)
```

---

## Engineering Decisions & Technical Trade-offs

### 1. In-Process EventBus with Defensive Registration Order
* **Decision**: Uses an in-process `EventEmitter` singleton (`src/events/eventBus.ts`) to decouple transactional request-response cycles from background side-effects.
* **Trade-off**: Events operate in-process within Node.js memory. Multi-instance cluster scaling requires migrating event publication to a shared broker (e.g., Redis Pub/Sub).
* **Outcome**: Delivers sub-millisecond event dispatch with zero broker latency. To prevent missed events on startup, automation subscribers are registered in `src/index.ts` *before* route listeners are mounted.

### 2. Multi-Worker Atomic Lock on `ScheduledTask`
* **Decision**: Background tasks in the `ScheduledTask` table are claimed using conditional atomic updates:
  ```typescript
  await prisma.scheduledTask.updateMany({
    where: { id: task.id, locked_at: null },
    data: { locked_at: new Date(), locked_by: workerId }
  });
  ```
* **Trade-off**: Requires database round-trips for task state coordination.
* **Outcome**: Prevents race conditions and duplicate executions when multiple server processes or cron workers run concurrently. Tasks with expired leases are recovered automatically by failure monitors.

### 3. Dynamic Intra-State vs Inter-State GST Engine
* **Decision**: Evaluates taxation rules by matching the customer's delivery state against `SystemSetting.company_registered_state` (with a fallback to `env.COMPANY_STATE`).
* **Trade-off**: Requires state string normalization on customer address inputs.
* **Outcome**: Guarantees compliance with Indian GST regulations by automatically applying `CGST` ($9\%$) + `SGST` ($9\%$) for local transactions, or `IGST` ($18\%$) for out-of-state facility jobs.

### 4. Raw-Body Webhook HMAC Signature Verification
* **Decision**: Validates Meta webhook signatures (`X-Hub-Signature-256`) against the unparsed request buffer captured via `express.json({ verify: ... })`.
* **Trade-off**: Slightly increases memory retention per incoming webhook request.
* **Outcome**: Eliminates verification failures caused by JSON parser key re-ordering, protecting CRM endpoints against request spoofing and tampering. Signatures are checked using `crypto.timingSafeEqual`.

### 5. Cascade Job Cancellation & Terminal FSM Locks (BUG-001 Guard)
* **Decision**: Cancelling a parent `Booking` immediately cascades to cancel its child `Job`. The API rejects any subsequent attempt to assign a technician, reschedule, or update the status of a cancelled job.
* **Trade-off**: Requires explicit state checks across all job modification endpoints.
* **Outcome**: Prevents technician dispatch leaks, avoiding wasted travel costs and customer disputes on cancelled orders.

### 6. Cloudflare R2 S3-Compatible Media Offloading
* **Decision**: Streams generated invoice PDFs, expense receipts, and job inspection photos directly to Cloudflare R2 via `@aws-sdk/client-s3`.
* **Trade-off**: Introduces an external cloud dependency for media storage.
* **Outcome**: Eliminates egress bandwidth costs, avoids storing binary buffers in PostgreSQL, and keeps database backups compact.

---

## Tech Stack & Package Versions

| Layer | Component | Version | Purpose |
| :--- | :--- | :--- | :--- |
| **Backend Runtime** | Node.js | `>=20.x` | High-throughput asynchronous runtime (ES Modules). |
| **Backend Framework**| Express | `^5.2.1` | REST API framework with native async error handling. |
| **Language** | TypeScript | `^6.0.3` | Static typing across models, services, and API controllers. |
| **Database & ORM** | PostgreSQL / Prisma | `16+` / `^5.22.0` | Primary relational database with type-safe query generation. |
| **Frontend Framework**| React | `^19.2.7` | Component-based Single Page Application. |
| **Frontend Tooling** | Vite | `^8.1.1` | Fast development server and production bundler. |
| **Server State** | TanStack Query | `^5.101.2` | Data fetching, background synchronization, and caching. |
| **Client Routing** | React Router DOM | `^7.18.1` | Declarative routing with private session guards. |
| **CSS System** | Tailwind CSS | `^3.4.17` | Utility-first styling with responsive layouts. |
| **UI Primitives** | Radix UI | Latest | Accessible unstyled primitives (Dialog, Dropdown, Popover). |
| **PDF Generation** | PDFKit | `^0.19.1` | Programmatic vector PDF compilation for Tax Invoices and Quotes. |
| **Cloud Storage** | Cloudflare R2 / AWS S3 SDK | `^3.1085.0`| Zero-egress object storage for media and generated documents. |
| **Task Scheduler** | node-cron | `^4.6.0` | In-process periodic cron runner for background sweeps. |
| **Security & Auth** | bcrypt / jsonwebtoken | `^6.0` / `^9.0` | Password hashing (10 rounds) and stateless JWT authorization. |
| **Input Validation** | Zod / Joi | `^4.4` / `^18.2` | Ingress schema validation on incoming request payloads. |
| **Messaging & CAPI**| Meta Graph API | `v18.0` | WhatsApp Cloud messaging and Conversions API integration. |

---

## Project Directory Structure

```
ZOLVEX-CRM/
├── zolvex-crm-backend/
│   ├── prisma/
│   │   ├── schema.prisma              # PostgreSQL schema (52 models/enums)
│   │   └── seed.ts                    # System roles & Super Admin seeder
│   ├── src/
│   │   ├── automations/               # Asynchronous EventBus subscribers
│   │   │   ├── complaintAutomations.ts    # Complaint escalation & alerts
│   │   │   ├── conversationAutomation.ts  # WhatsApp thread & inbox automation
│   │   │   ├── customerAutomations.ts     # 24H booking reminders, payment receipts
│   │   │   ├── feedbackAutomations.ts     # Post-job CSAT feedback dispatchers
│   │   │   ├── metaCapiAutomations.ts     # Meta Conversions API offline event sync
│   │   │   ├── operationsAutomations.ts   # Technician alerts & supervisor escalations
│   │   │   └── whatsappAutomations.ts     # Inbound message parsing & auto-replies
│   │   ├── config/
│   │   │   └── env.ts                 # Validated environment configuration (Zod)
│   │   ├── controllers/               # API route controllers
│   │   ├── events/
│   │   │   └── eventBus.ts            # Decoupled singleton in-process EventBus
│   │   ├── middlewares/
│   │   │   ├── auth.middleware.ts     # JWT verification & request protection
│   │   │   ├── rbac.middleware.ts     # Role-based authorization middleware
│   │   │   ├── error.middleware.ts    # Centralized HTTP error handler
│   │   │   └── validate.middleware.ts # Joi/Zod request payload validators
│   │   ├── providers/
│   │   │   ├── TemplateRenderer.ts    # Notification variable compilation
│   │   │   └── whatsapp.provider.ts   # Meta Cloud API HTTP integration
│   │   ├── routes/
│   │   │   └── v1/                    # Modular API route definitions (27 modules)
│   │   ├── services/                  # Business logic & database operations
│   │   │   ├── booking.service.ts     # Booking creation & cascade cancellation
│   │   │   ├── invoice.service.ts     # GST calculation & invoice compilation
│   │   │   ├── job.service.ts         # Job FSM transitions & media handling
│   │   │   ├── metaCapi.service.ts    # Meta Conversions API queue & dispatch
│   │   │   ├── pdf.service.ts         # PDFKit invoice compilation & R2 upload
│   │   │   └── report.service.ts      # Financial summaries & GST compliance reports
│   │   ├── utils/
│   │   │   ├── logger.ts              # Structured logging utility
│   │   │   └── sequence.ts            # Concurrency-safe sequence numbering
│   │   ├── workers/
│   │   │   ├── cronSweeper.ts         # 10-second multi-worker database task runner
│   │   │   └── notificationWorker.ts  # Queue worker with exponential backoff retries
│   │   └── index.ts                   # Express server entrypoint & listener setup
│   ├── .env.example                   # Complete reference environment configuration
│   └── package.json
│
├── zolvex-crm-frontend/
│   ├── src/
│   │   ├── components/                # Reusable layouts, headers, and UI primitives
│   │   ├── config/                    # Axios interceptors & environment configuration
│   │   ├── features/                  # Domain-driven feature modules
│   │   │   ├── auth/                  # Authentication & session recovery
│   │   │   ├── bookings/              # Booking management & scheduling
│   │   │   ├── complaints/            # Escalation ticketing & dispute resolution
│   │   │   ├── customers/             # Customer 360-view & saved address book
│   │   │   ├── expenses/              # Expense tracking & approval workflows
│   │   │   ├── feedback/              # CSAT review summaries & ratings
│   │   │   ├── invoices/              # Tax invoice list & PDF preview
│   │   │   ├── jobs/                  # Dispatch board, mobile job lifecycle, visual calendar
│   │   │   ├── leads/                 # Lead pipeline & Meta attribution
│   │   │   ├── payments/              # Payment ledger & receipt issuance
│   │   │   ├── quotes/                # Quotation builder & customer approvals
│   │   │   ├── reports/               # Financial, operational & GST dashboards
│   │   │   ├── settings/              # System settings & checklist templates
│   │   │   └── whatsapp/              # Real-time two-way WhatsApp CRM Inbox
│   │   ├── routes/
│   │   │   └── index.tsx              # React Router v7 routes with private guards
│   │   ├── App.tsx                    # Query client & application wrapper
│   │   └── main.tsx                   # Frontend entrypoint
│   ├── vite.config.ts
│   └── package.json
│
└── README.md
```

---

## Installation & Getting Started

### Prerequisites
- **Node.js**: Version `20.x` or newer
- **npm**: Version `9.x` or newer
- **PostgreSQL**: Version `16+` (Local instance or hosted via Neon, Supabase, Railway)

### 1. Setup Backend
```bash
cd zolvex-crm-backend

# Install dependencies
npm install

# Copy environment variables
cp .env.example .env
# Edit .env with your PostgreSQL database credentials

# Run database migrations
npx prisma migrate dev --name init

# Seed system roles and default Super Admin account
npx prisma db seed

# Start development server
npm run dev
```
*The backend API will start on: `http://localhost:5000`*

### 2. Setup Frontend
```bash
cd ../zolvex-crm-frontend

# Install dependencies
npm install

# Start Vite development server
npm run dev
```
*The frontend portal will start on: `http://localhost:5173`*

### 3. Default Seed Credentials
The database seeder initializes default administrative credentials:
- **Phone**: `9999999999`
- **Password**: `admin123`
- **Role**: `Super Admin`

---

## Environment Configuration

Configure variables in `zolvex-crm-backend/.env` based on [`backend/.env.example`](zolvex-crm-backend/.env.example).

### Core Variables
| Variable | Description | Example / Default |
| :--- | :--- | :--- |
| `PORT` | Express API server port | `5000` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://user:password@localhost:5432/zolvex?sslmode=require` |
| `JWT_SECRET` | Cryptographically random 64-character hex key | `node -e "console.log(crypto.randomBytes(64).toString('hex'))"` |
| `JWT_EXPIRES_IN` | Token validity lifetime | `1d` |
| `FRONTEND_URL` | Allowed CORS origins (comma-separated for multiple) | `http://localhost:5173` |
| `COMPANY_STATE` | Company origin state for GST calculations | `Maharashtra` |
| `PROVIDER_MODE` | Integration mode (`mock`, `sandbox`, `production`) | `mock` (use `mock` for zero external dependencies) |

### External Integrations (Sandbox & Production)
| Variable | Description |
| :--- | :--- |
| `META_ACCESS_TOKEN` | Meta WhatsApp Cloud API Permanent System User Token |
| `META_PHONE_NUMBER_ID` | WhatsApp Business Account (WABA) Phone Number ID |
| `META_VERIFY_TOKEN` | Webhook verification token configured in Meta App Dashboard |
| `META_APP_SECRET` | Meta App Secret for validating `X-Hub-Signature-256` HMAC headers |
| `META_CAPI_DATASET_ID` | Dataset / Pixel ID for Meta Conversions API offline event dispatch |
| `R2_ACCOUNT_ID` | Cloudflare account ID for R2 storage |
| `R2_ACCESS_KEY_ID` | Cloudflare R2 S3 API Access Key |
| `R2_SECRET_ACCESS_KEY`| Cloudflare R2 S3 API Secret Key |
| `R2_BUCKET` | Destination bucket name (`zolvex-media`) |
| `R2_PUBLIC_URL` | Custom public CDN domain (`https://media.zolvex.in`) |
| `SMTP_HOST` / `SMTP_PORT`| SMTP host and port (e.g. SendGrid, Amazon SES, or Gmail App Password) |
| `SMTP_USER` / `SMTP_PASS`| SMTP authentication credentials |
| `WEBSITE_WEBHOOK_SECRET`| Secret token for validating public website lead form submissions |

---

## Testing & Quality Assurance

The project contains automated verification suites ensuring end-to-end data integrity:

```bash
cd zolvex-crm-backend

# Run Phase 5 regression tests & BUG-001 integrity verification
npx tsx test-regression.ts

# Run end-to-end financial audit (Quote -> Booking -> Invoice -> Payment -> GST)
node audit-finance.js

# Test Meta Click-to-WhatsApp (CTWA) webhook HMAC verification
node test-ctwa-webhook.js
```

### Verified Test Assertions

```
▶ BUG-001 Integrity & Cascade Verification
  ✔ Rejects technician assignment on a cancelled job
  ✔ Cascade-cancels child job when parent booking is cancelled
  ✔ Blocks rescheduling and status modifications on cancelled jobs

▶ Job Lifecycle State Machine (FSM)
  ✔ Enforces valid transitions: Assigned -> Accepted -> Travelling -> Arrived -> Started -> Completed
  ✔ Blocks re-assignment or rescheduling of a Completed job
  ✔ Enforces mandatory Before/After photo attachments prior to completion

▶ Financial & GST Calculation Audit
  ✔ Correctly applies Intra-state taxes (CGST 9% + SGST 9%) for in-state service addresses
  ✔ Correctly applies Inter-state taxes (IGST 18%) for out-of-state service addresses
  ✔ Prevents invoice total mismatch against booking snapshot
  ✔ Reconciles partial payments: updates balance_due and transitions status to "Partial"
  ✔ Enforces zero duplicate invoice and receipt sequence generation

▶ Meta CTWA & Conversions API (CAPI)
  ✔ Verifies X-Hub-Signature-256 HMAC-SHA256 signatures using timingSafeEqual
  ✔ Ingests referral attribution (ctwa_clid, ad_id) into LeadAttribution
  ✔ Dispatches idempotent offline conversion events without blocking CRM requests
```

---

## API Reference

Base URL prefix: `/api/v1`. Protected routes require a valid Bearer JWT: `Authorization: Bearer <token>`.

### Authentication & User Management
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/login` | Public | Authenticates credentials; returns JWT token and user profile. |
| `GET` | `/auth/me` | Authenticated | Retrieves current authenticated session details. |
| `GET` | `/users` | City Manager+ | Retrieves staff directory filtered by city or role. |
| `PATCH`| `/users/:id` | Super Admin | Updates user information, active status, or skill tags. |

### Leads & Meta Attribution
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/leads` | Staff | Lists leads with pagination, status filters, and source filters. |
| `POST` | `/leads` | Staff | Manually creates a new lead with customer association. |
| `GET` | `/leads/:id` | Staff | Retrieves lead details including Meta ad attribution metadata. |
| `PATCH`| `/leads/:id/status` | Staff | Updates lead pipeline stage (`New` $\rightarrow$ `Qualified` $\rightarrow$ `Booked` / `Lost`). |

### Bookings & Scheduling
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/bookings` | Staff | Lists bookings filtered by city, date range, or status. |
| `POST` | `/bookings` | Staff | Creates a booking with dynamic GST calculation and address snapshot. |
| `GET` | `/bookings/:id` | Staff | Retrieves booking details with job and invoice associations. |
| `PATCH`| `/bookings/:id/cancel`| Staff | Cancels booking and cascade-cancels any linked job. |
| `POST` | `/bookings/convert-lead/:leadId` | Staff | Converts a qualified lead directly into a scheduled booking. |

### Job Dispatch & Field Operations
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/jobs` | Staff | Retrieves the dispatch board or technician work queue. |
| `GET` | `/jobs/calendar` | Staff | Returns aggregated jobs formatted for the visual dispatch calendar. |
| `PATCH`| `/jobs/:id/assign` | City Manager | Assigns a field technician to a pending job. |
| `PATCH`| `/jobs/:id/status` | Field Staff | Transitions job status through the strict FSM. |
| `POST` | `/jobs/:id/photos` | Field Staff | Uploads inspection photos (Before/After) to Cloudflare R2. |

### Invoices, Payments & Financial Reports
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/invoices` | Finance+ | Lists invoices filtered by payment status (`Unpaid`, `Partial`, `Paid`). |
| `POST` | `/invoices/from-booking/:bookingId` | City Manager+ | Manually compiles an invoice from a completed booking. |
| `GET` | `/invoices/:id/pdf` | Staff | Generates on-demand or returns Cloudflare R2 cached Tax Invoice PDF. |
| `POST` | `/payments` | Finance+ | Records customer payment, issues receipt, and updates balance due. |
| `GET` | `/reports/financial`| Finance+ | Aggregates gross revenue, collected payments, and outstanding balances. |
| `GET` | `/reports/gst` | Finance+ | Compiles GST tax liability reports (Intra-state vs Inter-state summaries). |

### WhatsApp CRM Inbox & Webhooks
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/whatsapp-webhook` | Public | Meta webhook verification handshake (`hub.challenge`). |
| `POST` | `/whatsapp-webhook` | Public | Ingests incoming WhatsApp messages, CTWA referrals, and status updates. |
| `GET` | `/whatsapp/threads` | Support+ | Lists active WhatsApp conversations sorted by latest interaction. |
| `POST` | `/whatsapp/threads/:id/send` | Support+ | Sends outbound message or template through Meta Cloud API. |
| `POST` | `/webhook/lead` | Public | Ingests lead submissions from website forms (`X-Webhook-Secret` secured). |

---

## Security & Defense-in-Depth

- **Stateless JWT Authorization**: User sessions are validated via signed JSON Web Tokens with client-side protections preventing browser Back-Forward cache (`bfcache`) leaks after logout.
- **Timing-Safe Cryptography**: Meta webhook signatures (`X-Hub-Signature-256`) are verified using `crypto.timingSafeEqual` over raw request buffers, preventing side-channel timing attacks.
- **Role-Based Access Control (RBAC)**: Enforces access restrictions across five hierarchical system roles:
  $$\text{Super Admin} > \text{City Manager} > \text{Finance} > \text{Support Agent} > \text{Field Staff}$$
- **HTTP Protocol Hardening**: Express ingress is secured with `helmet` for header hardening and strict origin-restricted CORS policies matching `FRONTEND_URL`.
- **Dual-Layer Validation**: Ingress payloads are validated via strict Zod and Joi schemas before executing controller or service logic.

---

## Known Limitations & Scaling Path

- **In-Process EventBus**: The event bus currently utilizes Node's in-process `EventEmitter`. In horizontally scaled, multi-instance production environments, this should transition to a distributed broker (such as Redis Pub/Sub or Apache Kafka) to coordinate event listeners across instances.
- **Local Webhook Ingress**: Testing Meta WhatsApp webhooks locally requires a publicly accessible HTTPS reverse proxy (such as Cloudflare Tunnels or ngrok) registered in the Meta App Developer Dashboard.
- **Mock Integration Mode**: When running without live Meta or SMTP credentials, setting `PROVIDER_MODE=mock` in `.env` safely logs communications without making outbound network requests.

---

## Roadmap

- [x] **Meta Click-to-WhatsApp Attribution**: Ingestion of referral attribution from ad clicks.
- [x] **Meta Conversions API (CAPI)**: Server-to-server offline event tracking (`Lead`, `Purchase`).
- [x] **Dual-State GST Compliance**: Dynamic Intra-State vs Inter-State tax billing engine.
- [x] **Two-Way WhatsApp CRM Inbox**: Real-time communication portal for customer support.
- [x] **Cloudflare R2 Integration**: Zero-egress PDF invoice and field media storage.
- [ ] Push Notifications for Field Staff via Firebase Cloud Messaging (PWA).
- [ ] Automated Route Optimization & Multi-Stop Dispatch using Google Distance Matrix.
- [ ] Customer Self-Service Portal for booking rescheduling and invoice downloads.
- [ ] Multi-tenant isolation for franchise and white-label agency operations.

---

## Authors & License

- **Author**: Akshit Bhandula
- **GitHub**: [@akshit-max](https://github.com/akshit-max)
- **Organization**: [MakeWithUs](https://github.com/makewithus)
- **Repositories**: 
  - Backend: [`zolvex-crm-backend`](https://github.com/makewithus/zolvex-crm-backend)
  - Frontend: [`zolvex-crm-frontend`](https://github.com/makewithus/zolvex-crm-frontend)
- **License**: Licensed under the [MIT License](LICENSE).
