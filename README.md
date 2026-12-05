🎯 Problem Statement

Research teams, students and professionals often spend significant time collecting information from multiple sources, comparing findings, identifying contradictions and preparing reliable research reports.

Manual research workflows can be time-consuming and may overlook conflicting evidence or unsupported claims.

💡 Our Solution — NexusAI

NexusAI is an autonomous multi-agent research intelligence platform that coordinates six specialized AI agents to transform complex research questions into structured, evidence-backed reports.

Instead of relying on a single AI response, NexusAI follows a coordinated research workflow involving planning, information retrieval, analysis, verification, critical review and report generation.

🤖 Six-Agent Collaboration

Agent| Responsibility
01 — Planner| Understands the research question and creates subtasks
02 — Researcher| Collects relevant information from web and academic sources
03 — Analyst| Compares evidence and synthesizes findings
04 — Verification| Checks claims and identifies contradictions
05 — Critic| Evaluates research quality and identifies gaps
06 — Report Generator| Produces structured reports with citations

✨ Key Features

- Autonomous six-agent research coordination
- Multi-part research question processing
- Live web research and academic source retrieval
- Cross-source evidence analysis
- Claim verification and contradiction detection
- Checkpoint-based workflow recovery
- Real-time progress updates using Server-Sent Events
- Citation-linked research reports
- Markdown and print-ready PDF exports
- Retry handling and fallback mechanisms

🛠️ Technology Stack

Frontend: React 19, TypeScript, Tailwind CSS v4, Vite

Backend: Node.js, Express 4, TypeScript

AI Integration: Google Gemini API and configured Gemini fallback model

Research: Tavily Search (when configured), Google Search Grounding, OpenAlex and Wikipedia APIs

Database: PostgreSQL / Neon with SQLite fallback

Other: Server-Sent Events, REST APIs, Git, GitHub

🧪 Testing and Evaluation

NexusAI is designed to be evaluated through realistic research questions.

Evaluation areas include:

- Correct completion of research tasks
- Coordination between all six agents
- Quality and relevance of retrieved sources
- Accuracy of claim verification
- Handling of conflicting information
- Recovery from timeouts and temporary API failures
- Quality and traceability of generated reports

Add actual test results and screenshots from your completed test runs here. Do not report unmeasured accuracy or performance figures.

🔐 Security and Responsible AI

- API keys are stored in environment variables.
- Sensitive credentials must never be committed to GitHub.
- Research findings should be supported by source references.
- Conflicting or uncertain claims should be clearly identified.
- Public or synthetic data is used for demonstrations.

🚀 Future Enhancements

- More advanced multi-agent orchestration
- Expanded academic research integrations
- Improved source reliability scoring
- More comprehensive research evaluation
- Additional report export formats

👥 Team

Team Name : Team Cerebra

Project: NexusAI — Autonomous Multi-Agent Research Intelligence Platform

Team Code : HK-RJ7UMK

Team Members:

* MEMBER 1 —> Preetham M K – Project Lead & AI Backend Developer
  Designed and developed the overall NexusAI multi-agent architecture.
  Implemented the six-agent orchestration workflow, including Planner, Research, Analysis, Verification, Critic, and Report Generator agents.
  Integrated Gemini API and research capabilities for intelligent information retrieval and processing.
  Developed backend services, agent coordination, checkpoint recovery, and error-handling mechanisms.
  Managed GitHub integration, project deployment preparation, and overall system development.
* MEMBER 2 —>   Pavan M D - Frontend Developer & Quality Assurance Engineer
  Developed and enhanced the user interface and user experience of the NexusAI platform.
  Worked on responsive frontend components, research workspace, and interactive dashboard.
  Assisted with frontend-backend API integration and real-time research progress visualization.
  Conducted application testing, identified UI and functional issues, and assisted in debugging.
  Contributed to documentation, testing, and deployment readiness.

🎥 Project Demonstration

Demo Video: [https://www.youtube.com/watch?v=JeFKL9Mw3P8]

GitHub Repository: [https://github.com/preethammk14/NexusAI]

Live Deployment: [https://nexus-ai-preet19.vercel.app]

🏆 Hackathon

Developed for Homingo Hack Days — Edition 01.

Track: Agents

Theme: AI for Real Problems

🙏 Acknowledgements

We acknowledge the developers and maintainers of the open-source libraries, APIs and AI tools used in this project.
