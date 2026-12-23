import { describe, expect, it } from 'vitest';
import { localizeErrorMessage, resolveRequestLocale } from './error-messages';

describe('request error localization', () => {
  it('resolves request locale from explicit header, Accept-Language, then instance default', () => {
    expect(resolveRequestLocale({ 'x-testmind-locale': 'en-US' }, 'zh-CN')).toBe('en-US');
    expect(resolveRequestLocale({ 'accept-language': 'en-US,en;q=0.9' }, 'zh-CN')).toBe('en-US');
    expect(resolveRequestLocale({ 'accept-language': 'fr-FR' }, 'en-US')).toBe('en-US');
    expect(resolveRequestLocale({}, 'zh-CN')).toBe('zh-CN');
  });

  it('translates Chinese server messages for English UI', () => {
    expect(localizeErrorMessage('请先在项目概览中配置 Git 仓库地址与分支', 'en-US')).toBe(
      'Configure the Git repository URL and branch in the project overview first',
    );
    expect(localizeErrorMessage('步骤 3 不存在', 'en-US')).toBe('Step 3 does not exist');
    expect(localizeErrorMessage('环境 "staging" 未配置 baseUrl', 'en-US')).toBe(
      'Environment "staging" has no baseUrl configured',
    );
  });

  it('translates common English API messages for Chinese UI', () => {
    expect(localizeErrorMessage('Authentication required', 'zh-CN')).toBe('请先登录');
    expect(localizeErrorMessage('Project not found', 'zh-CN')).toBe('项目不存在');
    expect(localizeErrorMessage('项目不存在', 'zh-CN')).toBe('项目不存在');
  });

  it('keeps unknown messages untouched', () => {
    expect(localizeErrorMessage('some custom message', 'en-US')).toBe('some custom message');
  });
});
