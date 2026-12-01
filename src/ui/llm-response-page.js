// Answer window (windows/llm-response.html): loading, streaming, code/explanation split, errors.
// Moved out of the page so its CSP needs no 'unsafe-inline' for scripts.
// Global variables
let currentLayout = 'split';
let hasCode = false;
let currentSkill = '';
let isInteractive = false;
let scrollableElements = [];
let initialized = false;

// Immediate logging to verify script execution
console.log('[LLM-RESPONSE] Script tag executed');

window.onerror = function(msg, url, line, col, error) {
    console.error('[LLM-RESPONSE] Window error:', msg, 'at line', line);
    return false;
};

document.addEventListener('DOMContentLoaded', function() {
    console.log('[LLM-RESPONSE] DOMContentLoaded fired');
    initLLMResponseWindow();
});

// Also try immediate init in case DOMContentLoaded already fired
if (document.readyState === 'complete' || document.readyState === 'interactive') {
    console.log('[LLM-RESPONSE] Document already ready, initializing now');
    setTimeout(initLLMResponseWindow, 0);
}

function initLLMResponseWindow() {
    if (initialized) return;
    initialized = true;
    
    console.log('[LLM-RESPONSE] Initializing window...');

    console.log('[LLM-RESPONSE] electronAPI exists:', !!window.electronAPI);
    console.log('[LLM-RESPONSE] onDisplayLlmResponse method:', typeof window.electronAPI?.onDisplayLlmResponse);
    
    // Set up event listeners using electronAPI from preload script
    if (window.electronAPI) {
        console.log('[LLM-RESPONSE] Setting up IPC listeners...');
        
        // Set up show-loading event listener
        window.electronAPI.onShowLoading(() => {
            setHeaderMetrics(null);
            console.log('[LLM-RESPONSE] show-loading received');
            requestActive = true; syncStopButton();
            showLoadingState();
        });
        
        // Listen for LLM response
        window.electronAPI.onDisplayLlmResponse(function() {
            console.log('[LLM-RESPONSE] ===== display-llm-response received! =====');
            console.log('[LLM-RESPONSE] arguments count:', arguments.length);
            
            try {
                // Get the data - could be first or second argument
                let actualData = null;
                if (arguments.length >= 2 && arguments[1] && typeof arguments[1] === 'object') {
                    actualData = arguments[1];
                } else if (arguments.length >= 1 && arguments[0] && typeof arguments[0] === 'object') {
                    actualData = arguments[0];
                }
                
                console.log('[LLM-RESPONSE] actualData keys:', actualData ? Object.keys(actualData) : 'null');
                
                const response = actualData?.content || actualData?.response;
                console.log('[LLM-RESPONSE] response found:', !!response, 'length:', response?.length);
                
                if (!response) {
                    console.error('[LLM-RESPONSE] No response content found!');
                    hideLoadingState();
                    return;
                }
                
                hideLoadingState();
                displayResponse(actualData);
                setupScrolling();
                setTimeout(verifyDisplayState, 500);
                console.log('[LLM-RESPONSE] Handler completed successfully');
            } catch (err) {
                console.error('[LLM-RESPONSE] Error in handler:', err.message, err.stack);
                hideLoadingState();
            }
        });
        
        // Streamed answer: render the text as it arrives; the final
        // display-llm-response then lays it out (split view for code).
        if (window.electronAPI.onLlmResponseStart) {
            window.electronAPI.onLlmResponseStart((_e, data) => {
                streamId = data && data.messageId ? data.messageId : null;
                streamText = '';
                streamSizeStep = 0;
                requestActive = true; syncStopButton();
                clearTimeout(streamTimer);
                streamTimer = null;
            });
        }
        if (window.electronAPI.onLlmResponseChunk) {
            window.electronAPI.onLlmResponseChunk((_e, data) => {
                if (!data || !streamId || data.messageId !== streamId || typeof data.delta !== 'string') return;
                streamText += data.delta;
                if (!streamTimer) streamTimer = setTimeout(renderStream, streamSizeStep ? 100 : 0);
            });
        }
        const showError = (title) => (_e, data) => {
            if (!requestActive) return; // not this window's request: keep the answer on screen
            requestActive = false; syncStopButton();
            streamId = null;
            clearTimeout(streamTimer);
            streamTimer = null;
            hideLoadingState();
            const reason = data && data.error ? String(data.error) : 'невідома помилка';
            showErrorState(data && data.title ? `${title}: ${data.title}` : `${title}: ${reason}`, data);
        };
        if (window.electronAPI.onLlmError) window.electronAPI.onLlmError(showError('Помилка ШІ'));
        if (window.electronAPI.onOcrError) window.electronAPI.onOcrError(showError('Не вдалося зробити знімок'));

        console.log('[LLM-RESPONSE] IPC listeners set up successfully');
    } else {
        console.error('[LLM-RESPONSE] electronAPI not available!');
    }
} // end initLLMResponseWindow

// ── Streaming ──
let streamId = null;
let streamText = '';
let streamTimer = null;
let streamSizeStep = 0;    // 0 = not sized yet, 1 = sized, 2 = sized for long text
let requestActive = false; // loading or streaming: errors replace the content only then
// Stop button (and Esc) while an answer is being written
function syncStopButton() {
    const btn = document.getElementById('stop-answer-btn');
    if (btn) btn.hidden = !(requestActive && streamId);
}
function stopAnswer() {
    if (window.electronAPI && window.electronAPI.stopAnswer) window.electronAPI.stopAnswer();
}
document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#stop-answer-btn')) stopAnswer(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && requestActive && streamId) { e.preventDefault(); stopAnswer(); } });


function renderStream() {
    streamTimer = null;
    if (!streamId || !streamText) return;
    hideLoadingState();
    const responseElement = document.getElementById('response-content');
    if (responseElement) responseElement.classList.remove('hidden');
    document.getElementById('split-layout').classList.add('hidden');
    document.getElementById('full-content').classList.remove('hidden');
    const full = document.getElementById('full-markdown');
    full.innerHTML = renderMarkdown(streamText);
    full.scrollTop = full.scrollHeight;
    // Size the window on the first chunk, and once more for long text.
    const step = streamText.split('\n').length > 30 ? 2 : 1;
    if (step > streamSizeStep) {
        streamSizeStep = step;
        window.electronAPI.resizeLlmWindowForContent(calculateContentMetrics(streamText, extractCodeBlocks(streamText)))
            .catch(() => {});
    }
}

// info (core/errors.js via main): hint = what to do, page = the settings page that fixes it
function showErrorState(text, info) {
    const responseElement = document.getElementById('response-content');
    if (responseElement) responseElement.classList.remove('hidden');
    document.getElementById('split-layout').classList.add('hidden');
    document.getElementById('full-content').classList.remove('hidden');
    const full = document.getElementById('full-markdown');
    full.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'llm-error-text';
    p.textContent = text;
    full.appendChild(p);
    if (info && info.hint) {
        const hint = document.createElement('p');
        hint.className = 'llm-error-hint';
        hint.textContent = info.hint;
        full.appendChild(hint);
    }
    if (info && info.page && window.electronAPI && window.electronAPI.showSettings) {
        const btn = document.createElement('button');
        btn.className = 'llm-error-action';
        btn.textContent = 'Відкрити налаштування';
        btn.addEventListener('click', () => window.electronAPI.showSettings(info.page));
        full.appendChild(btn);
    }
    if (info && info.detail && info.detail !== info.title) p.title = info.detail;
}

function showLoadingState() {
    const loadingElement = document.getElementById('loading');
    const responseElement = document.getElementById('response-content');
    
    if (loadingElement) {
        loadingElement.classList.remove('hidden');
        loadingElement.style.display = ''; // Remove any forced display styles
    }
    
    if (responseElement) {
        responseElement.classList.add('hidden');
    }
    
    console.log('Loading state shown - should see Analyzing...');
}

function hideLoadingState() {
    const loadingElement = document.getElementById('loading');
    if (loadingElement) {
        loadingElement.classList.add('hidden');
        loadingElement.style.display = 'none'; // Force hide
        console.log('Loading state hidden');
    } else {
        console.error('Loading element not found!');
    }
}

// AI text -> sanitized HTML with KaTeX formulas (src/ui/lib/mathrender.js).
function renderMarkdown(text) {
    return window.KnowlyMath.renderMarkdown(text);
}

function calculateContentMetrics(response, codeBlocks) {
    // Count lines in the response
    const lineCount = response.split('\n').length;
    
    // Check for long lines (over 80 characters)
    const hasLongLines = response.split('\n').some(line => line.length > 80);
    
    // Count code blocks
    const codeBlockCount = codeBlocks.length;
    
    // Estimate content complexity
    const hasCode = codeBlockCount > 0;
    const isLongContent = lineCount > 30;
    const hasMultipleCodeBlocks = codeBlockCount > 2;
    
    return {
        lineCount,
        hasLongLines,
        codeBlocks: codeBlockCount,
        hasCode,
        isLongContent,
        hasMultipleCodeBlocks,
        complexity: isLongContent || hasMultipleCodeBlocks ? 'high' : hasCode ? 'medium' : 'low'
    };
}

// Answer metrics in the header (src/ui/answer-metrics.js)
function setHeaderMetrics(meta) {
    const el = document.getElementById('answerMetrics');
    if (!el) return;
    const text = window.KnowlyMetrics ? window.KnowlyMetrics.format(meta && meta.timing) : '';
    el.textContent = text;
    if (text) el.title = window.KnowlyMetrics.tooltip(); else el.removeAttribute('title');
}

function displayResponse(data) {
    setHeaderMetrics(data && data.metadata);
    // Final answer: late chunks of this stream are ignored from now on.
    streamId = null;
    requestActive = false; syncStopButton();
    clearTimeout(streamTimer);
    streamTimer = null;
    // Show content
    const responseElement = document.getElementById('response-content');
    
    if (responseElement) {
        responseElement.classList.remove('hidden');
    }

    // Parse the response - check both content and response properties for compatibility
    const response = data.content || data.response;
    
    if (!response) {
        console.error('No response data received', {
            dataKeys: Object.keys(data),
            hasContent: !!data.content,
            hasResponse: !!data.response
        });
        return;
    }
    
    // Check if response contains code blocks
    const codeBlocks = extractCodeBlocks(response);
    hasCode = codeBlocks.length > 0;

    // Calculate content metrics for dynamic sizing
    const contentMetrics = calculateContentMetrics(response, codeBlocks);

    if (hasCode) {
        // Split layout: text on left, code on right
        displaySplitLayout(response, codeBlocks);
    } else {
        // Full layout: all content in one panel
        displayFullLayout(response);
    }
    
    // Request dynamic window sizing based on content
    setTimeout(() => {
        window.electronAPI.resizeLlmWindowForContent(contentMetrics)
            .then(result => {
            })
            .catch(error => {
                console.error('Failed to resize window:', error);
            });
    }, 200);
}

function setupScrolling() {
    // Set up scrollable elements based on current layout
    setTimeout(() => {
        if (hasCode) {
            scrollableElements = [
                document.querySelector('.text-panel .panel-content'),
                document.querySelector('.code-panel .panel-content')
            ].filter(el => el !== null);
        } else {
            scrollableElements = [
                document.querySelector('.full-content-inner')
            ].filter(el => el !== null);
        }
        // Reset scroll positions and ensure elements are focusable
        scrollableElements.forEach(element => {
            element.scrollTop = 0;
            element.scrollLeft = 0;
            element.setAttribute('tabindex', '0');
        });

        // Enable scrolling if interactive mode is on
        if (isInteractive) {
            enableScrolling();
        }
    }, 100);
}

function enableScrolling() {
    scrollableElements.forEach(element => {
        if (element) {
            // Enable mouse/trackpad scrolling with smooth behavior
            element.style.scrollBehavior = 'smooth';
            
            // Add mouse enter handler to ensure focus for scrolling
            element.addEventListener('mouseenter', handleMouseEnter, { passive: true });
            element.addEventListener('mouseleave', handleMouseLeave, { passive: true });
            
            // Add wheel event for enhanced scrolling
            element.addEventListener('wheel', handleWheelScroll, { passive: false });
            
        }
    });
}

function disableScrolling() {
    scrollableElements.forEach(element => {
        if (element) {
            element.removeEventListener('mouseenter', handleMouseEnter);
            element.removeEventListener('mouseleave', handleMouseLeave);
            element.removeEventListener('wheel', handleWheelScroll);
        }
    });
}

function handleMouseEnter(e) {
    // Focus the element for keyboard scrolling and ensure it's ready for mouse scrolling
    e.target.focus({ preventScroll: true });
    e.target.style.cursor = 'grab';
}

function handleMouseLeave(e) {
    e.target.style.cursor = 'default';
}

function handleWheelScroll(e) {
    // Allow natural scrolling behavior
    // Don't prevent default to maintain smooth native scrolling
    console.log('Wheel scroll detected on element');
}

function extractCodeBlocks(text) {
    const blocks = [];
    if (!text) return blocks;
    const regex = /(```|~~~)([^\n]*)\n([\s\S]*?)\1/g; // supports ```lang and ~~~lang
    let match;
    while ((match = regex.exec(text)) !== null) {
        const info = (match[2] || '').trim();
        const langToken = (info.split(/\s+/)[0] || '').replace(/[^\w+#.-]/g, '').slice(0, 30) || 'text';
        blocks.push({ language: langToken, code: match[3], fullMatch: match[0] });
    }
    return blocks;
}

function attachCopy(btn, text) {
    btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
            let ok = false;
            if (window.electronAPI && typeof window.electronAPI.copyToClipboard === 'function') {
                ok = await window.electronAPI.copyToClipboard(text);
            }
            if (!ok) {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(text);
                    ok = true;
                } else {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    document.body.appendChild(ta);
                    ta.select();
                    document.execCommand('copy');
                    ta.remove();
                    ok = true;
                }
            }
            if (ok) {
                btn.classList.add('copied');
                const original = btn.textContent;
                btn.textContent = 'Скопійовано';
                setTimeout(() => { btn.classList.remove('copied'); btn.textContent = original || 'Копіювати'; }, 1200);
            }
        } catch (err) { console.warn('Copy failed', err); }
    })
}

function renderCopyButtonsInFullMarkdown(container) {
    // Add copy buttons to all code blocks in full markdown view
    const pres = container.querySelectorAll('pre');
    pres.forEach(pre => {
        // Avoid duplicate buttons
        if (pre.querySelector('.copy-btn')) return;
        const code = pre.querySelector('code');
        const text = code ? code.textContent : pre.textContent;
        const btn = document.createElement('button');
        btn.className = 'copy-btn';
        btn.textContent = 'Копіювати';
        attachCopy(btn, text || '');
        pre.style.position = 'relative';
        pre.appendChild(btn);
    });
}

function displaySplitLayout(response, codeBlocks) {
    // Show split layout, hide full layout
    document.getElementById('split-layout').classList.remove('hidden');
    document.getElementById('full-content').classList.add('hidden');

    // Remove code blocks from text content
    let textContent = response;
    codeBlocks.forEach(block => {
        textContent = textContent.replace(block.fullMatch, '');
    });

    // Clean up text content
    textContent = textContent.replace(/\n\s*\n\s*\n/g, '\n\n').trim();

    // Render text content
    const textHtml = renderMarkdown(textContent);
    document.getElementById('text-content').innerHTML = textHtml;

    // Render code blocks
    const codeContainer = document.getElementById('code-content');
    codeContainer.innerHTML = '';

    if (codeBlocks.length === 0) {
        codeContainer.innerHTML = '<div class="no-code">No code examples found</div>';
    } else {
        codeBlocks.forEach((block, index) => {
            const codeBlock = document.createElement('div');
            codeBlock.className = 'code-block';
            codeBlock.innerHTML = `
                <div class="code-header">${block.language.toUpperCase()}</div>
                <div class="code-content">
                    <pre><code class="language-${block.language}">${escapeHtml(block.code)}</code></pre>
                </div>
            `;
            const pre = codeBlock.querySelector('pre');
            pre.style.position = 'relative';
            const btn = document.createElement('button');
            btn.className = 'copy-btn';
            btn.textContent = 'Копіювати';
            attachCopy(btn, block.code || '');
            pre.appendChild(btn);

            codeContainer.appendChild(codeBlock);
        });
    }

    // Highlight code if Prism is available
    if (typeof Prism !== 'undefined') {
        Prism.highlightAll();
    }
}

function displayFullLayout(response) {
    // Show full layout, hide split layout
    document.getElementById('split-layout').classList.add('hidden');
    document.getElementById('full-content').classList.remove('hidden');

    // Render full markdown
    const html = renderMarkdown(response);
    const full = document.getElementById('full-markdown');
    full.innerHTML = html;

    // Highlight any code if Prism is available
    if (typeof Prism !== 'undefined') {
        Prism.highlightAll();
    }

    // Add copy buttons to code blocks in full view
    const pres = full.querySelectorAll('pre');
    pres.forEach(pre => {
        if (pre.querySelector('.copy-btn')) return;
        const code = pre.querySelector('code');
        const text = code ? code.textContent : pre.textContent;
        const btn = document.createElement('button');
        btn.className = 'copy-btn';
        btn.textContent = 'Копіювати';
        attachCopy(btn, text || '');
        pre.style.position = 'relative';
        pre.appendChild(btn);
    });
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}


// Handle window focus
window.addEventListener('focus', () => {
    console.log('LLM Response window focused');
});

// Handle window close
window.addEventListener('beforeunload', () => {
    console.log('LLM Response window closing');
});

// Add keyboard scrolling support for when interactive
document.addEventListener('keydown', (e) => {
    if (!isInteractive) return;
    
    const activeElement = document.activeElement;
    let targetElement = null;
    
    // Find the currently focused scrollable element
    for (let element of scrollableElements) {
        if (element === activeElement || element.contains(activeElement)) {
            targetElement = element;
            break;
        }
    }
    
    // Default to first scrollable element if none focused
    if (!targetElement && scrollableElements.length > 0) {
        targetElement = scrollableElements[0];
    }
    
    if (!targetElement) return;
    
    const scrollAmount = 50; // Pixels to scroll
    
    switch(e.key) {
        case 'ArrowUp':
            e.preventDefault();
            targetElement.scrollBy({ top: -scrollAmount, behavior: 'smooth' });
            break;
        case 'ArrowDown':
            e.preventDefault();
            targetElement.scrollBy({ top: scrollAmount, behavior: 'smooth' });
            break;
        case 'ArrowLeft':
            e.preventDefault();
            targetElement.scrollBy({ left: -scrollAmount, behavior: 'smooth' });
            break;
        case 'ArrowRight':
            e.preventDefault();
            targetElement.scrollBy({ left: scrollAmount, behavior: 'smooth' });
            break;
        case 'PageUp':
            e.preventDefault();
            targetElement.scrollBy({ top: -targetElement.clientHeight * 0.8, behavior: 'smooth' });
            break;
        case 'PageDown':
            e.preventDefault();
            targetElement.scrollBy({ top: targetElement.clientHeight * 0.8, behavior: 'smooth' });
            break;
        case 'Home':
            e.preventDefault();
            targetElement.scrollTo({ top: 0, behavior: 'smooth' });
            break;
        case 'End':
            e.preventDefault();
            targetElement.scrollTo({ top: targetElement.scrollHeight, behavior: 'smooth' });
            break;
    }
});

// Add verification function to ensure content is properly displayed
function verifyDisplayState() {
    const loadingElement = document.getElementById('loading');
    const responseElement = document.getElementById('response-content');
    
    const isLoadingHidden = loadingElement ? loadingElement.classList.contains('hidden') : true;
    const isContentVisible = responseElement ? !responseElement.classList.contains('hidden') : false;
    
    console.log('Display state verification:', {
        loadingHidden: isLoadingHidden,
        contentVisible: isContentVisible,
        windowVisible: !document.hidden
    });
    
    if (!isLoadingHidden || !isContentVisible) {
        console.warn('Display state inconsistent - forcing correction');
        if (loadingElement) {
            loadingElement.classList.add('hidden');
            loadingElement.style.display = 'none';
        }
        if (responseElement) {
            responseElement.classList.remove('hidden');
        }
    }
}

// Add global debugging function
window.debugLLMWindow = function() {
    console.log('=== LLM Window Debug Info ===');
    console.log('Current layout:', currentLayout);
    console.log('Has code:', hasCode);
    console.log('Is interactive:', isInteractive);
    console.log('Scrollable elements:', scrollableElements.length);
    
    const loadingElement = document.getElementById('loading');
    const responseElement = document.getElementById('response-content');
};

// Close button handler
(function(){
    const btn = document.getElementById('close-window-btn');
    if (btn) {
        btn.addEventListener('click', () => {
            try {
                if (window.electronAPI && window.electronAPI.closeWindow) {
                    window.electronAPI.closeWindow();
                } else if (window.api && window.api.send) {
                    window.api.send('quit-app');
                } else {
                    window.close();
                }
            } catch (e) {
                try { window.close(); } catch (_) {}
            }
        });
    }
})();
