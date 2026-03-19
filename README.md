<p align="center">
  <img src="media/logo.png" width="120" alt="Planora logo"/>
</p>

<h1 align="center">Planora</h1>

<p align="center">
Visual SQL Execution Plan Analyzer for MySQL
</p>

<p align="center">
Understand and optimize MySQL queries faster with visual execution plans, query risk detection, and index suggestions.
</p>

---

## ✨ Overview

Understanding MySQL `EXPLAIN` output can be difficult and time-consuming.

**Planora** helps developers quickly analyze query execution plans by transforming raw EXPLAIN data into visual insights.

With Planora you can:

- Visualize **join trees**
- Detect **performance risks**
- Understand **join paths**
- Get **index suggestions**

All analysis runs **100% locally**.

---

## ✨ Features

### 📊 SQL Risk Score

Quickly evaluate the potential performance risk of a query.

Planora analyzes the execution plan and generates a **risk score** to highlight potential performance issues.

---

### 🌲 Visual Join Tree

Understand how tables are joined in the execution plan.

Planora converts complex execution plans into a **readable join tree** so you can easily see the query structure.

---

### 🔗 Join Path Analysis

See the **join order** and estimated row counts in the query execution plan.

This helps developers quickly understand query behavior and detect inefficient join patterns.

---

### ⚠️ Query Diagnostics

Detect common performance issues automatically, including:

- filesort
- temporary tables
- join buffer
- full table scans

Planora highlights these problems and explains why they may affect performance.

---

### 🧠 Index Suggestions

Planora can suggest indexes to improve query performance.

Example suggestion:
CREATE INDEX idx_orders_user_id ON orders(user_id);
---

## 🚀 Usage

1️⃣ Select a SQL query in the editor

2️⃣ Right-click the selected SQL

3️⃣ Click **Planora: Analyze SQL**

Planora will automatically:

- run `EXPLAIN FORMAT=JSON`
- analyze the execution plan
- visualize query behavior
- detect performance risks

---

## 🖥 Example

### Light Theme

<img src="media/demo_light.png" width="100%" />


### Dark Theme

<img src="media/demo_dark.png" width="100%" />

---

## ⚙ Requirements

You need access to a **MySQL database**.

Configure your connection in **VSCode Settings**:

- Planora: MySQL Host
- Planora: MySQL Port
- Planora: MySQL User
- Planora: MySQL Password
- Planora: MySQL Database

---

## 🔐 Privacy

Planora runs completely **locally**.

- No SQL is uploaded
- No telemetry
- No external services

Your queries and database structure remain **private**.

---

## 🛣 Roadmap

Future improvements may include:

- PostgreSQL support
- Advanced index recommendations
- Query rewrite suggestions
- AI-assisted SQL optimization
- Visual execution plan graphs

---

## 📦 Installation

Install directly from the **VSCode Marketplace**.

Search for: Planora

---

## 🤝 Contributing

Contributions are welcome.

If you find a bug or have a feature request, please open an issue.

---
