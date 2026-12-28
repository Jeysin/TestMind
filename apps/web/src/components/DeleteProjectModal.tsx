import { ExclamationCircleFilled } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Input, Modal, message, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n';
import { projectsApi } from '@/services/api';

export interface DeleteProjectTarget {
  id: string;
  name: string;
}

export function DeleteProjectModal({
  open,
  project,
  onClose,
  onDeleted,
}: {
  open: boolean;
  project: DeleteProjectTarget | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [confirmName, setConfirmName] = useState('');

  useEffect(() => {
    if (open) setConfirmName('');
  }, [open]);

  const deleteMutation = useMutation({
    mutationFn: (projectId: string) => projectsApi.remove(projectId),
    onSuccess: (_data, projectId) => {
      message.success(t('项目已删除'));
      queryClient.removeQueries({ queryKey: ['project', projectId] });
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      setConfirmName('');
      onClose();
      onDeleted?.();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const handleClose = () => {
    if (deleteMutation.isPending) return;
    setConfirmName('');
    onClose();
  };

  const canConfirm =
    Boolean(project) && confirmName.trim() === project?.name.trim() && !deleteMutation.isPending;

  const handleConfirm = () => {
    if (project && canConfirm) {
      deleteMutation.mutate(project.id);
    }
  };

  return (
    <Modal
      title={t('删除项目')}
      open={open && Boolean(project)}
      onCancel={handleClose}
      onOk={handleConfirm}
      okText={t('永久删除')}
      cancelText={t('取消')}
      okButtonProps={{ danger: true, disabled: !canConfirm }}
      confirmLoading={deleteMutation.isPending}
      maskClosable={false}
      destroyOnHidden
    >
      {project && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Alert
            type="error"
            showIcon
            icon={<ExclamationCircleFilled />}
            message={t('此操作不可恢复')}
            description={t(
              '将永久删除项目「{name}」及其全部数据（测试计划、用例、套件、报告、缺陷、环境、密钥、成员等）和对象存储产物。',
              { name: project.name },
            )}
          />
          <div>
            <Typography.Text>
              {t('请输入项目名称 {name} 以确认删除：', { name: project.name })}
            </Typography.Text>
            <Input
              style={{ marginTop: 8 }}
              value={confirmName}
              onChange={(event) => setConfirmName(event.target.value)}
              onPressEnter={handleConfirm}
              placeholder={project.name}
              autoComplete="off"
              maxLength={120}
            />
          </div>
        </div>
      )}
    </Modal>
  );
}
