// The AI model runs in the visitor's browser with WebLLM, so there is no
// server and no API key. Computers get the smarter 2B model; phones and
// low-memory devices get the smaller 0.8B model, which downloads faster.
const WEBLLM_URL = 'https://esm.run/@mlc-ai/web-llm@0.2.89';
const MODELS = {
  large: { id: 'Qwen3.5-2B-q4f16_1-MLC', label: 'Qwen3.5 2B', size: 'about 1 GB' },
  small: { id: 'Qwen3.5-0.8B-q4f16_1-MLC', label: 'Qwen3.5 0.8B', size: 'about 450 MB' },
};
// Small models copy names from the prompt, so keep it short and say plainly
// what the assistant is.
const SYSTEM_PROMPT =
  'You are AI Assistant, a helpful AI chatbot. You are an AI, not a person. ' +
  'Answer the question accurately and clearly in plain English. ' +
  'Keep replies short unless the user asks for detail. If you are not sure, say so.';
// Greedy decoding: temperature 0 makes the model always pick its most likely
// next word, so the same question gets the same answer. The model files
// default to temperature 1.0, which made the small model ramble. A light
// repetition penalty stops greedy decoding from getting stuck in a loop.
const SAMPLING = { temperature: 0, top_p: 1, repetition_penalty: 1.05, seed: 0 };
// Both models have a 4096-token window. Keep the conversation well under it
// (roughly 3 characters per token), leaving room for the reply.
const HISTORY_CHAR_BUDGET = 7500;
const NO_WEBGPU_MESSAGE =
  'This chatbot runs the AI right in your browser, and it needs a browser with WebGPU ' +
  'and a working graphics chip to do that. Please try a recent version of Chrome, Edge ' +
  'or Safari (version 26 or newer).';

function errorText(err) {
  return err ? String(err.message || err) : '';
}

function isNoGpuError(err) {
  return /compatible GPU|WebGPU is not available/i.test(errorText(err));
}

function isNetworkError(err) {
  return /NetworkError|network error|Failed to fetch|Load failed|ERR_/i.test(errorText(err));
}

const NETWORK_RETRIES = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Turn WebLLM's progress text into something short and readable.
function describeProgress(report, model, cached) {
  const text = (report && report.text) || '';
  const match = text.match(/(\d+)MB (fetched|loaded)\. (\d+)% completed/);
  if (match) {
    const [, mb, kind, pct] = match;
    return kind === 'fetched'
      ? { text: `Downloading ${model.label}: ${mb} MB of ${model.size.replace('about ', '~')} (${pct}%)`, progress: pct / 100 }
      : { text: `Loading ${model.label} into memory... ${pct}%`, progress: pct / 100 };
  }
  if (/Finish loading/i.test(text)) {
    return { text: `Starting ${model.label}...`, progress: 1 };
  }
  return { text: cached ? `Loading ${model.label}...` : `Starting download of ${model.label} (${model.size})...`, progress: -1 };
}

// Turn the small set of Markdown that chat models use (bold, italics, code,
// lists, headings, paragraphs) into HTML. Everything is escaped first, so the
// model's text can't add its own HTML to the page.
function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderInline(text) {
  // Odd pieces are inside backticks: show them as code, untouched.
  return text
    .split('`')
    .map((piece, index) => {
      if (index % 2 === 1) return `<code>${piece}</code>`;
      return piece
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    })
    .join('');
}

function renderMarkdown(markdown) {
  const parts = escapeHtml(markdown).split(/```/);
  let html = '';
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      // Inside a code fence: drop the language name on the first line.
      html += `<pre><code>${part.replace(/^[\w+-]*\n/, '')}</code></pre>`;
      return;
    }
    let list = null;
    let paragraph = [];
    const flushParagraph = () => {
      if (paragraph.length) html += `<p>${paragraph.map(renderInline).join('<br>')}</p>`;
      paragraph = [];
    };
    const closeList = () => {
      if (list) html += `</${list}>`;
      list = null;
    };
    part.split('\n').forEach((line) => {
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
      const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
      if (bullet || numbered) {
        flushParagraph();
        const type = bullet ? 'ul' : 'ol';
        if (list !== type) {
          closeList();
          html += `<${type}>`;
          list = type;
        }
        // Keep the model's own numbers, so steps split by blank lines
        // don't all show as 1.
        html += bullet
          ? `<li>${renderInline(bullet[1])}</li>`
          : `<li value="${numbered[1]}">${renderInline(numbered[2])}</li>`;
      } else if (heading) {
        flushParagraph();
        closeList();
        html += `<p><strong>${renderInline(heading[1])}</strong></p>`;
      } else if (!line.trim()) {
        flushParagraph();
        closeList();
      } else {
        closeList();
        paragraph.push(line);
      }
    });
    flushParagraph();
    closeList();
  });
  return html;
}

function isStorageError(err) {
  return /quota|storage|disk full|no space/i.test(
    errorText(err) + ' ' + (err && err.name ? err.name : '')
  );
}

function errorDetails(err) {
  const text = errorText(err).replace(/\s+/g, ' ').trim();
  return text ? ` (Details: ${text.slice(0, 160)})` : '';
}

// DuckDuckGo and in-app browsers on Android run on Android's WebView, which
// often can't run WebGPU models even when Chrome on the same phone can.
function browserHint() {
  const ua = navigator.userAgent || '';
  if (/DuckDuckGo|; wv\)/i.test(ua)) {
    return ' This browser is built on Android WebView, which often can\'t run the model. Opening this page in Chrome should work.';
  }
  return '';
}

function isSmallDevice() {
  const ua = navigator.userAgent || '';
  const mobile =
    (navigator.userAgentData && navigator.userAgentData.mobile) ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const lowMemory = navigator.deviceMemory !== undefined && navigator.deviceMemory <= 4;
  return mobile || lowMemory;
}

class ChatBot {
  constructor() {
    this.engine = null;
    this.enginePromise = null;
    this.model = null;
    this.chatHistory = [];
    this.loadAttempt = 0;
    this.initializeElements();
    this.initializeEventListeners();
    this.initializeTheme();
    this.messageHistory = [];
    this.isTyping = false;
  }

  initializeElements() {
    // Main elements
    this.welcomeSection = document.getElementById('welcomeSection');
    this.messagesContainer = document.getElementById('messagesContainer');
    this.messages = document.getElementById('messages');
    this.messageInput = document.getElementById('messageInput');
    this.sendBtn = document.getElementById('sendBtn');
    this.loadingOverlay = document.getElementById('loadingOverlay');
    this.toastContainer = document.getElementById('toastContainer');
    
    // Header elements
    this.themeToggle = document.getElementById('themeToggle');
    this.clearChat = document.getElementById('clearChat');
    
    // Input elements
    this.charCount = document.getElementById('charCount');
    this.modelStatus = document.getElementById('modelStatus');
    this.progressBar = document.getElementById('modelProgress');
    this.progressFill = document.getElementById('modelProgressFill');
    this.attachBtn = document.getElementById('attachBtn');
    
    // Suggestion chips
    this.suggestionChips = document.querySelectorAll('.chip');
  }

  initializeEventListeners() {
    // Send message events
    this.sendBtn.addEventListener('click', () => this.handleSendMessage());
    this.messageInput.addEventListener('keydown', (e) => this.handleKeyDown(e));
    this.messageInput.addEventListener('input', () => this.handleInputChange());
    
    // Header actions
    this.themeToggle.addEventListener('click', () => this.toggleTheme());
    this.clearChat.addEventListener('click', () => this.clearConversation());
    
    // Suggestion chips
    this.suggestionChips.forEach(chip => {
      chip.addEventListener('click', () => {
        const message = chip.dataset.message;
        this.messageInput.value = message;
        this.handleInputChange();
        this.handleSendMessage();
      });
    });

    // Auto-resize textarea
    this.messageInput.addEventListener('input', () => this.autoResizeTextarea());

    // Start downloading the model as soon as the visitor shows interest, so it
    // is often ready by the time they finish typing.
    const warmUp = () => this.loadEngine().catch(() => {});
    this.messageInput.addEventListener('focus', warmUp, { once: true });
    this.suggestionChips.forEach((chip) => chip.addEventListener('pointerdown', warmUp, { once: true }));
  }

  initializeTheme() {
    const savedTheme = localStorage.getItem('chatbot-theme') || 'light';
    this.setTheme(savedTheme);
  }

  handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.handleSendMessage();
    }
  }

  handleInputChange() {
    const value = this.messageInput.value.trim();
    const length = this.messageInput.value.length;
    
    // Update character count
    this.charCount.textContent = `${length}/2000`;
    
    // Update send button state
    this.sendBtn.disabled = !value || this.isTyping;
    
    // Update character count color
    if (length > 1800) {
      this.charCount.style.color = 'var(--error-color)';
    } else if (length > 1500) {
      this.charCount.style.color = 'var(--warning-color)';
    } else {
      this.charCount.style.color = 'var(--text-tertiary)';
    }
  }

  autoResizeTextarea() {
    this.messageInput.style.height = 'auto';
    this.messageInput.style.height = Math.min(this.messageInput.scrollHeight, 128) + 'px';
  }

  async handleSendMessage() {
    const message = this.messageInput.value.trim();
    if (!message || this.isTyping) return;

    // Hide welcome section and show messages
    this.showMessagesContainer();

    // Add user message
    this.addMessage(message, 'user');

    // Clear input
    this.messageInput.value = '';
    this.handleInputChange();
    this.autoResizeTextarea();

    // Show typing indicator
    this.showTypingIndicator();

    try {
      const engine = await this.loadEngine();
      const messages = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...this.recentHistory(message),
        { role: 'user', content: message },
      ];

      const stream = await engine.chat.completions.create({
        messages,
        stream: true,
        max_tokens: 1024,
        ...SAMPLING,
        extra_body: { enable_thinking: false },
      });

      // Keep the "thinking" dots up until the first words of the answer
      // arrive, since reading the question can take a few seconds on a phone.
      let bubble = null;
      let raw = '';
      for await (const chunk of stream) {
        raw += (chunk.choices[0] && chunk.choices[0].delta.content) || '';
        const visible = this.cleanReply(raw);
        if (!visible) continue;
        if (!bubble) {
          this.hideTypingIndicator();
          this.isTyping = true;
          this.handleInputChange();
          bubble = this.addMessage('', 'bot');
        }
        bubble.innerHTML = renderMarkdown(visible);
        this.scrollToBottom();
      }
      if (!bubble) {
        this.hideTypingIndicator();
        bubble = this.addMessage('', 'bot');
      }
      const reply = this.cleanReply(raw) || 'Sorry, I could not come up with an answer. Please try asking another way.';
      bubble.innerHTML = renderMarkdown(reply);
      this.chatHistory.push({ role: 'user', content: message }, { role: 'assistant', content: reply });
      this.isTyping = false;
      this.handleInputChange();
    } catch (error) {
      this.hideTypingIndicator();
      this.isTyping = false;
      this.handleInputChange();
      this.addMessage(error.userMessage || 'Sorry, I encountered an error. Please try again.', 'bot');
      if (!error.userMessage) {
        this.showToast('Error', error.message, 'error');
      }
      console.error('Chat error:', error);
    }
  }

  // The most recent complete question-and-answer pairs that fit the budget
  // together with the new message.
  recentHistory(newMessage) {
    let used = newMessage.length;
    const kept = [];
    for (let i = this.chatHistory.length - 2; i >= 0; i -= 2) {
      const pair = this.chatHistory.slice(i, i + 2);
      const size = pair.reduce((total, m) => total + m.content.length, 0);
      if (used + size > HISTORY_CHAR_BUDGET) break;
      used += size;
      kept.unshift(...pair);
    }
    return kept;
  }

  // Remove any "thinking" section the model adds before its answer.
  cleanReply(text) {
    return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
  }

  loadEngine() {
    if (this.enginePromise) return this.enginePromise;

    this.enginePromise = (async () => {
      if (!navigator.gpu) {
        const err = new Error('WebGPU is not available');
        err.userMessage = NO_WEBGPU_MESSAGE + browserHint();
        throw err;
      }

      const webllm = await import(WEBLLM_URL);
      const models = isSmallDevice() ? [MODELS.small] : [MODELS.large, MODELS.small];

      // Try each model with the browser's Cache API first. If the browser runs
      // out of room for it there, try again with IndexedDB, which some
      // browsers give more space.
      const attempts = [];
      for (const model of models) {
        attempts.push({ model, cacheBackend: 'cache' }, { model, cacheBackend: 'indexeddb' });
      }

      let lastError;
      for (let i = 0; i < attempts.length; i++) {
        const { model, cacheBackend } = attempts[i];
        const isStorageRetry = cacheBackend === 'indexeddb';
        if (isStorageRetry && !isStorageError(lastError)) continue;

        // A dropped connection on a big download is common on phones. Files
        // that finished are already saved, so trying again picks up from
        // there instead of starting over.
        for (let tryNumber = 1; tryNumber <= NETWORK_RETRIES; tryNumber++) {
          try {
            return await this.loadModel(webllm, model, cacheBackend);
          } catch (err) {
            lastError = err;
            console.warn(`Could not load ${model.id} (${cacheBackend}, try ${tryNumber})`, err);
            if (!isNetworkError(err) || tryNumber === NETWORK_RETRIES) break;
            this.setStatus(`Connection dropped, trying again (${tryNumber + 1} of ${NETWORK_RETRIES})...`, -1);
            await sleep(2000 * tryNumber);
          }
        }
        // Without a usable GPU, or with a connection that keeps failing, the
        // smaller model won't load either.
        if (isNoGpuError(lastError) || isNetworkError(lastError)) break;
      }

      const err = lastError || new Error('Could not load the AI model');
      if (isNoGpuError(err)) {
        err.userMessage = NO_WEBGPU_MESSAGE + browserHint();
      } else if (isNetworkError(err)) {
        err.userMessage =
          "Sorry, the AI model's download kept getting interrupted. Please check your internet " +
          'connection and try again. A VPN, ad blocker or private DNS setting can also block the ' +
          "site the model downloads from (huggingface.co)." + errorDetails(err);
      } else if (isStorageError(err)) {
        err.userMessage =
          "Sorry, this browser didn't give the page enough storage space to save the AI model. " +
          'Freeing up space on the device or using Chrome usually fixes this.' +
          browserHint() + errorDetails(err);
      } else {
        err.userMessage =
          "Sorry, the AI model couldn't load in this browser. The device may not have enough " +
          'graphics memory, or the download was interrupted. Please try again, or use Chrome.' +
          browserHint() + errorDetails(err);
      }
      throw err;
    })();

    // Let a later message try again if loading failed.
    this.enginePromise.catch(() => {
      this.enginePromise = null;
      this.loadAttempt++;
      this.setStatus('Runs in your browser', null);
    });
    return this.enginePromise;
  }

  async loadModel(webllm, model, cacheBackend) {
    const attempt = ++this.loadAttempt;
    const appConfig = { ...webllm.prebuiltAppConfig, cacheBackend };
    const cached = await webllm.hasModelInCache(model.id, appConfig).catch(() => false);
    const start = describeProgress(null, model, cached);
    this.setStatus(start.text, start.progress);

    const worker = new Worker(new URL('worker.js', window.location.href), { type: 'module' });
    // WebLLM doesn't notice if the worker itself fails to start, so listen
    // for that here instead of waiting forever.
    const workerFailed = new Promise((_, reject) => {
      worker.addEventListener('error', (event) => {
        reject(new Error(`The model worker failed: ${event.message || 'unknown error'}`));
      });
    });

    try {
      const engine = await Promise.race([
        webllm.CreateWebWorkerMLCEngine(worker, model.id, {
          appConfig,
          initProgressCallback: (report) => {
            // Progress messages can still arrive after a failed attempt.
            if (attempt !== this.loadAttempt) return;
            const update = describeProgress(report, model, cached);
            this.setStatus(update.text, update.progress);
          },
        }),
        workerFailed,
      ]);
      this.engine = engine;
      this.model = model;
      this.setStatus(`Running ${model.label} in your browser`, null);
      return engine;
    } catch (err) {
      this.loadAttempt++;
      worker.terminate();
      // Errors from the worker can arrive as plain strings.
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  setStatus(text, progress) {
    if (this.modelStatus) this.modelStatus.textContent = text;
    if (!this.progressBar) return;
    // progress: null hides the bar, -1 shows a moving bar while waiting
    // for the first numbers, and 0 to 1 fills it.
    if (progress === null || progress === undefined) {
      this.progressBar.classList.remove('visible', 'indeterminate');
    } else if (progress < 0) {
      this.progressBar.classList.add('visible', 'indeterminate');
      this.progressFill.style.width = '';
    } else {
      this.progressBar.classList.add('visible');
      this.progressBar.classList.remove('indeterminate');
      this.progressFill.style.width = `${Math.round(progress * 100)}%`;
    }
    const typingLabel = this.messages.querySelector('.typing .typing-indicator span');
    if (typingLabel && progress !== null && progress !== undefined) {
      typingLabel.textContent = text;
    }
  }

  showMessagesContainer() {
    this.welcomeSection.classList.add('hidden');
    this.messagesContainer.classList.add('visible');
  }

  addMessage(text, sender) {
    const messageElement = document.createElement('div');
    messageElement.className = `message ${sender}`;
    
    const avatar = document.createElement('div');
    avatar.className = 'message-avatar';
    avatar.innerHTML = sender === 'user' ? '<i class="fas fa-user"></i>' : '<i class="fas fa-robot"></i>';
    
    const content = document.createElement('div');
    content.className = 'message-content';
    
    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.textContent = text;
    
    const time = document.createElement('div');
    time.className = 'message-time';
    time.textContent = this.formatTime(new Date());
    
    content.appendChild(bubble);
    content.appendChild(time);
    messageElement.appendChild(avatar);
    messageElement.appendChild(content);
    
    this.messages.appendChild(messageElement);
    this.scrollToBottom();
    
    // Store message in history
    this.messageHistory.push({ text, sender, timestamp: new Date() });
    return bubble;
  }

  showTypingIndicator() {
    this.isTyping = true;
    this.sendBtn.disabled = true;
    
    const typingElement = document.createElement('div');
    typingElement.className = 'message bot typing';
    typingElement.innerHTML = `
      <div class="message-avatar">
        <i class="fas fa-robot"></i>
      </div>
      <div class="message-content">
        <div class="typing-indicator">
          <div class="typing-dots">
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
          </div>
          <span>${this.engine ? 'AI is thinking...' : 'Getting the AI ready...'}</span>
        </div>
      </div>
    `;
    
    this.messages.appendChild(typingElement);
    this.scrollToBottom();
  }

  hideTypingIndicator() {
    this.isTyping = false;
    this.handleInputChange();
    
    const typingElement = this.messages.querySelector('.typing');
    if (typingElement) {
      typingElement.remove();
    }
  }

  scrollToBottom() {
    setTimeout(() => {
      this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
    }, 100);
  }

  formatTime(date) {
    return date.toLocaleTimeString([], { 
      hour: '2-digit', 
      minute: '2-digit',
      hour12: true 
    });
  }

  toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme');
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    this.setTheme(newTheme);
  }

  setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('chatbot-theme', theme);
    
    const icon = this.themeToggle.querySelector('i');
    if (theme === 'dark') {
      icon.className = 'fas fa-sun';
      this.themeToggle.title = 'Switch to light mode';
    } else {
      icon.className = 'fas fa-moon';
      this.themeToggle.title = 'Switch to dark mode';
    }
  }

  clearConversation() {
    if (this.messageHistory.length === 0) {
      this.showToast('Info', 'No conversation to clear', 'warning');
      return;
    }

    // Show confirmation
    if (confirm('Are you sure you want to clear the conversation?')) {
      this.messages.innerHTML = '';
      this.messageHistory = [];
      this.chatHistory = [];
      this.messagesContainer.classList.remove('visible');
      this.welcomeSection.classList.remove('hidden');
      this.showToast('Success', 'Conversation cleared', 'success');
    }
  }

  showToast(title, message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    
    const iconMap = {
      success: 'fas fa-check-circle',
      error: 'fas fa-exclamation-circle',
      warning: 'fas fa-exclamation-triangle',
      info: 'fas fa-info-circle'
    };
    
    toast.innerHTML = `
      <div class="toast-icon">
        <i class="${iconMap[type]}"></i>
      </div>
      <div class="toast-content">
        <div class="toast-title">${title}</div>
        <div class="toast-message">${message}</div>
      </div>
    `;
    
    this.toastContainer.appendChild(toast);
    
    // Trigger animation
    setTimeout(() => toast.classList.add('visible'), 100);
    
    // Auto remove after 4 seconds
    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  showLoadingOverlay() {
    this.loadingOverlay.classList.add('visible');
  }

  hideLoadingOverlay() {
    this.loadingOverlay.classList.remove('visible');
  }
}

// Initialize the chatbot when the page loads
document.addEventListener('DOMContentLoaded', () => {
  new ChatBot();
});

// Add some utility functions for enhanced UX
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    // Focus input when user returns to tab
    const messageInput = document.getElementById('messageInput');
    if (messageInput && !messageInput.disabled) {
      messageInput.focus();
    }
  }
});

// Handle online/offline status
window.addEventListener('online', () => {
  document.body.classList.remove('offline');
});

window.addEventListener('offline', () => {
  document.body.classList.add('offline');
});

// Add keyboard shortcuts
document.addEventListener('keydown', (e) => {
  // Ctrl/Cmd + K to focus input
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
    e.preventDefault();
    const messageInput = document.getElementById('messageInput');
    if (messageInput) {
      messageInput.focus();
    }
  }
  
  // Escape to clear input
  if (e.key === 'Escape') {
    const messageInput = document.getElementById('messageInput');
    if (messageInput && document.activeElement === messageInput) {
      messageInput.value = '';
      messageInput.dispatchEvent(new Event('input'));
    }
  }
});
