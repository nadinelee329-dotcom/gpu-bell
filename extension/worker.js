// Adapted from Knightly711/autodl-sentinel, extension/worker.js.
chrome.action.onClicked.addListener(async tab => {
  if (!tab.url || !/^https:\/\/www\.autodl\.com\/market\/list\/?(?:[?#]|$)/.test(tab.url)) {
    await chrome.action.setBadgeText({tabId:tab.id, text:"市场"});
    await chrome.action.setTitle({tabId:tab.id,title:"GPU Bell\n请在个人账号的 AutoDL 算力市场页点击"});
    return;
  }
  const url=chrome.runtime.getURL("connect.html");
  const existing=(await chrome.runtime.getContexts({contextTypes:["TAB"]}))
    .find(c=>c.documentUrl?.split("#")[0]===url && c.tabId>=0);
  if (existing) {
    await chrome.tabs.update(existing.tabId,{active:true});
    return;
  }
  await chrome.tabs.create({url:url+"#"+tab.id,windowId:tab.windowId, index:tab.index+1});
});
